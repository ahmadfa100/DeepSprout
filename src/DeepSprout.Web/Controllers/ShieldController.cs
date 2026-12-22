using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize(Policy = PersonalRecords.IndividualPolicy)]
[Route("api/shield")]
[RequestSizeLimit(4096)]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class ShieldController(DeepSproutV5DbContext db, IAntiforgery antiforgery, TimeProvider clock,
    IWebHostEnvironment environment, IConfiguration configuration, Entitlements entitlements) : ControllerBase
{
    internal const string VerificationBrowser = "ChromeVerification";
    private const string SettingsKey = "verificationReminder";
    private const string ChallengeKey = "verificationChallenge";
    private const string TestCatalogPrefix = "DeepSproutOnboardingTest_";
    private static readonly string[] SupportedSites = ["instagram.com", "youtube.com", "tiktok.com", "facebook.com",
        "x.com", "reddit.com", "snapchat.com", "netflix.com", "twitch.tv", "pinterest.com"];
    private sealed record PendingChallenge(Guid InstallationId, byte[] Hash, DateTime ExpiresAtUtc);
    private sealed record UsageScope(string[] Sites, Dictionary<string, int> SiteSeconds);

    [HttpGet]
    public async Task<IActionResult> Read(CancellationToken ct)
    {
        if (!VerificationEnabled()) return Ok(new { verificationEnabled = false });
        var owner = await PersonalRecords.PersonId(db, User, ct);
        var person = await db.Set<Person>().AsNoTracking().SingleOrDefaultAsync(row => row.Id == owner, ct);
        var profile = await db.Set<IndividualProfile>().AsNoTracking().SingleOrDefaultAsync(row => row.PersonId == owner, ct);
        if (person is null || profile is null) return Forbid();
        var installations = await db.Set<ExtensionInstallation>().AsNoTracking()
            .Where(row => row.PersonId == owner && row.BrowserCode == VerificationBrowser && row.Status == "Connected")
            .OrderByDescending(row => row.PairedAtUtc)
            .Select(row => new { installationId = row.InstallationPublicId, row.PairedAtUtc }).ToListAsync(ct);
        return Ok(new
        {
            verificationEnabled = true,
            subject = $"server-{person.PublicId:N}",
            requestToken = antiforgery.GetAndStoreTokens(HttpContext).RequestToken,
            settings = ShieldDocument(profile)[SettingsKey]?.Deserialize<ShieldReminderSettings>(),
            installations
        });
    }

    [HttpGet("usage")]
    public async Task<IActionResult> Usage(CancellationToken ct)
    {
        if (!VerificationEnabled()) return Ok(new { verificationEnabled = false });
        var owner = await PersonalRecords.PersonId(db, User, ct);
        // Keep installations and changes in selected-site scope separate. Show accepted batches, not daily totals.
        var rows = await (from period in db.Set<BrowserUsagePeriod>().AsNoTracking()
                          join installation in db.Set<ExtensionInstallation>().AsNoTracking()
                              on period.InstallationId equals installation.Id
                          where period.PersonId == owner && installation.PersonId == owner &&
                                installation.BrowserCode == VerificationBrowser && period.DomainsJson != null
                          orderby period.ReceivedAtUtc descending, period.Id descending
                          select period).Take(20).ToListAsync(ct);
        var observations = rows.Select(row => new ShieldUsageEvidence(row.LocalDate, row.TimeZoneId,
            JsonSerializer.Deserialize<UsageScope>(row.DomainsJson!)!.Sites, row.ObservedSeconds, row.CoverageSeconds));
        return Ok(new { verificationEnabled = true, observations });
    }

    [HttpPut("settings")]
    public Task<IActionResult> SaveSettings(ShieldReminderSettings input, CancellationToken ct) =>
        Write(async (profile, personId, _) =>
        {
            if (!ValidSites(input.Sites) || input.ThresholdSeconds is < 5 or > 14400)
                return BadRequest("Choose supported sites and one allowed reminder threshold.");
            // Plan limit on protected sites (only while enforcement is on). Saved settings are never removed.
            if (await entitlements.ShieldSitesBlocked(personId, input.Sites!.Length, ct) is { } planLimit)
                return Entitlements.Limit(this, planLimit, "plus");
            var document = ShieldDocument(profile);
            document[SettingsKey] = JsonSerializer.SerializeToNode(input with { Sites = input.Sites!.Order(StringComparer.Ordinal).ToArray() });
            profile.ShieldSettingsJson = document.ToJsonString();
            return Ok();
        }, ct);

    [HttpPost("challenge")]
    public Task<IActionResult> Challenge(ShieldChallengeRequest input, CancellationToken ct) =>
        Write((profile, _, now) =>
        {
            if (!input.VerificationConsent || input.InstallationId == Guid.Empty)
                return Task.FromResult<IActionResult>(BadRequest("Explicit verification pairing is required."));
            var challenge = Convert.ToHexString(RandomNumberGenerator.GetBytes(32)).ToLowerInvariant();
            var expires = now.AddMinutes(5);
            var document = ShieldDocument(profile);
            document[ChallengeKey] = JsonSerializer.SerializeToNode(new PendingChallenge(input.InstallationId, Hash(challenge)!, expires));
            profile.ShieldSettingsJson = document.ToJsonString();
            return Task.FromResult<IActionResult>(Ok(new { challenge, expiresAtUtc = expires }));
        }, ct);

    [HttpPost("pair")]
    public Task<IActionResult> Pair(ShieldPairRequest input, CancellationToken ct) =>
        Write(async (profile, personId, now) =>
        {
            var document = ShieldDocument(profile);
            var pending = document[ChallengeKey]?.Deserialize<PendingChallenge>();
            var credentialHash = Hash(input.Credential);
            if (input.InstallationId == Guid.Empty || pending is null || input.InstallationId != pending.InstallationId ||
                now >= pending.ExpiresAtUtc || !Matches(input.Challenge, pending.Hash) || credentialHash is null ||
                Matches(input.Credential, pending.Hash) || input.ExtensionVersion is not ("0.1.0" or "0.2.0"))
                return BadRequest("Pairing was denied. Request a new code.");

            if (await db.Set<ExtensionInstallation>().AnyAsync(row => row.InstallationPublicId == input.InstallationId, ct))
                return Conflict("This installation ID cannot be paired again.");

            document.Remove(ChallengeKey);
            profile.ShieldSettingsJson = document.ToJsonString();
            db.Add(new ExtensionInstallation
            {
                PersonId = personId, InstallationPublicId = input.InstallationId, BrowserCode = VerificationBrowser,
                ExtensionVersion = input.ExtensionVersion, SyncKeyHash = credentialHash, Status = "Connected",
                PairedAtUtc = now, CreatedAtUtc = now
            });
            return Ok(new { input.InstallationId });
        }, ct);

    [HttpDelete("installations/{installationId:guid}")]
    public Task<IActionResult> Revoke(Guid installationId, CancellationToken ct) =>
        Write(async (_, personId, now) =>
        {
            var installation = await Installation(personId, installationId, ct);
            if (installation is null) return NotFound();
            if (installation.Status != "Revoked")
            {
                installation.Status = "Revoked";
                installation.RevokedAtUtc = now;
            }
            return Ok();
        }, ct);

    [HttpPost("sync")]
    public Task<IActionResult> Sync(ShieldUsageRequest input, CancellationToken ct) =>
        Write(async (_, personId, now) =>
        {
            var installation = await Installation(personId, input.InstallationId, ct);
            if (installation is null || installation.Status != "Connected" || !Matches(input.Credential, installation.SyncKeyHash))
                return StatusCode(403, "Pair the current installation again.");

            if (input.Sequence is < 1 or > 9_007_199_254_740_991 || !ValidSites(input.Sites) ||
                input.SiteSeconds is not { Count: > 0 } seconds || seconds.Count > input.Sites!.Length ||
                seconds.Any(site => !input.Sites!.Contains(site.Key, StringComparer.Ordinal) || site.Value is <= 0 or > 86400) ||
                input.CoverageSeconds is <= 0 or > 86400 || seconds.Values.Sum() != input.CoverageSeconds ||
                !ValidDay(input.LocalDate, input.TimeZone, installation.PairedAtUtc, now))
                return BadRequest("Invalid selected-site observation.");

            var scope = JsonSerializer.Serialize(new UsageScope(input.Sites!.Order(StringComparer.Ordinal).ToArray(),
                seconds.OrderBy(site => site.Key, StringComparer.Ordinal).ToDictionary()));
            var periods = db.Set<BrowserUsagePeriod>().Where(row => row.InstallationId == installation.Id && row.PersonId == personId);
            var duplicate = await periods.SingleOrDefaultAsync(row => row.SequenceNo == input.Sequence, ct);
            if (duplicate is not null)
            {
                return duplicate.LocalDate == input.LocalDate && duplicate.TimeZoneId == input.TimeZone &&
                    duplicate.CoverageSeconds == input.CoverageSeconds && duplicate.DomainsJson == scope
                    ? Ok(new { acknowledged = input.Sequence }) : Conflict("This sequence already has different data.");
            }
            var last = await periods.MaxAsync(row => (long?)row.SequenceNo, ct) ?? 0;
            if (input.Sequence != last + 1) return Conflict("Send observations in sequence.");
            var covered = await periods.Where(row => row.LocalDate == input.LocalDate && row.TimeZoneId == input.TimeZone)
                .SumAsync(row => row.CoverageSeconds, ct);
            if (covered > 86400 - input.CoverageSeconds) return BadRequest("Observation exceeds the daily coverage bound.");

            db.Add(new BrowserUsagePeriod
            {
                PersonId = personId, InstallationId = installation.Id, LocalDate = input.LocalDate, TimeZoneId = input.TimeZone!,
                ObservedSeconds = input.CoverageSeconds, CoverageSeconds = input.CoverageSeconds, SequenceNo = input.Sequence,
                DomainsJson = scope, ReceivedAtUtc = now, CreatedAtUtc = now
            });
            installation.LastSeenAtUtc = now;
            return Ok(new { acknowledged = input.Sequence });
        }, ct);

    private async Task<IActionResult> Write(Func<IndividualProfile, long, DateTime, Task<IActionResult>> command, CancellationToken ct)
    {
        if (!VerificationEnabled()) return StatusCode(503, "Server Shield collection is pending consent and retention approval.");
        var expectedOrigin = $"{Request.Scheme}://{Request.Host}";
        if ((Request.Headers.TryGetValue("Origin", out var origin) && origin != expectedOrigin) ||
            Request.Headers["Sec-Fetch-Site"] == "cross-site")
            return StatusCode(403);

        var id = await PersonalRecords.PersonId(db, User, ct);
        if (id is not { } owner) return Forbid();
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(ct);
            var profile = await PersonalRecords.Lock(db, owner, ct);
            if (profile is null) return Forbid();
            var result = await command(profile, owner, PersonalRecords.Now(clock));
            if (result is OkResult or OkObjectResult)
            {
                await db.SaveChangesAsync(ct);
                await transaction.CommitAsync(ct);
            }
            return result;
        }
        catch (Exception exception) when (exception is DbUpdateException or SqlException)
        {
            return StatusCode(503, "Shield could not save. Keep the pending observation and retry.");
        }
    }

    private bool VerificationEnabled()
    {
        if (!environment.IsDevelopment() || !configuration.GetValue<bool>("Shield:DisposableVerification") ||
            HttpContext.Connection.RemoteIpAddress is not { } ip || !IPAddress.IsLoopback(ip) ||
            Request.Host.Host is not ("127.0.0.1" or "localhost"))
            return false;
        var connection = new SqlConnectionStringBuilder(db.Database.GetConnectionString());
        return connection.DataSource.Equals("localhost", StringComparison.OrdinalIgnoreCase) &&
            connection.InitialCatalog.StartsWith(TestCatalogPrefix, StringComparison.Ordinal) &&
            Guid.TryParseExact(connection.InitialCatalog[TestCatalogPrefix.Length..], "N", out _);
    }

    private Task<ExtensionInstallation?> Installation(long owner, Guid publicId, CancellationToken ct) =>
        db.Set<ExtensionInstallation>().SingleOrDefaultAsync(row => row.PersonId == owner &&
            row.InstallationPublicId == publicId && row.BrowserCode == VerificationBrowser, ct);

    private static JsonObject ShieldDocument(IndividualProfile profile) =>
        profile.ShieldSettingsJson is null ? new JsonObject() : JsonNode.Parse(profile.ShieldSettingsJson)!.AsObject();

    private static bool ValidSites(string[]? sites) => sites is { Length: > 0 and <= 10 } &&
        sites.Distinct(StringComparer.Ordinal).Count() == sites.Length &&
        sites.All(site => SupportedSites.Contains(site, StringComparer.Ordinal));

    private static byte[]? Hash(string? token) => token is { Length: 64 } &&
        token.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f')
        ? SHA256.HashData(Convert.FromHexString(token)) : null;

    private static bool Matches(string? token, byte[] expected) =>
        Hash(token) is { } hash && CryptographicOperations.FixedTimeEquals(hash, expected);

    private static bool ValidDay(DateOnly day, string? timeZone, DateTime paired, DateTime now)
    {
        if (timeZone is not { Length: > 0 and <= 80 } ||
            (timeZone != "UTC" && !TimeZoneInfo.TryConvertIanaIdToWindowsId(timeZone, out _)) ||
            !TimeZoneInfo.TryFindSystemTimeZoneById(timeZone, out var zone)) return false;
        var firstDay = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(paired, zone));
        var currentDay = DateOnly.FromDateTime(TimeZoneInfo.ConvertTimeFromUtc(now, zone));
        return day >= firstDay && day <= currentDay;
    }
}
