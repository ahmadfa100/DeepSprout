using System.Globalization;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

// Azm's API. Every action uses the signed-in person from the auth cookie; nothing here accepts a person id.
// When the local AI or audio service is down, these actions say so and the rest of DeepSprout keeps working.
[ApiController]
[Authorize]
[Route("api/azm")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class AzmController(DeepSproutV5DbContext db, AzmSettings settings, AzmAgent agent, AzmTools tools, OllamaClient ollama,
    AzmAudioClient audio, IAntiforgery antiforgery, TimeProvider clock, Entitlements entitlements, VerificationEmail email) : ControllerBase
{
    private static readonly string[] KnownPages =
        ["home", "recovery", "weekly-review", "training", "shield", "garden", "insights", "explore", "community", "profile",
         "student", "staff", "institution", "admin"];

    private static readonly string[] AudioTypes = ["audio/webm", "audio/ogg", "audio/wav", "audio/x-wav", "audio/mp4", "audio/mpeg"];

    [HttpGet("status")]
    public async Task<ActionResult<AzmStatus>> Status(CancellationToken ct)
    {
        var token = antiforgery.GetAndStoreTokens(HttpContext).RequestToken;
        if (!settings.Enabled)
            return new AzmStatus(false, true, false, false, null, false, null, token, "Azm is turned off on this server.");
        var individual = User.HasClaim(PersonalRecords.IndividualClaim, "true");
        var model = await ollama.Health(ct);
        var voice = await audio.Health(ct);
        var ready = model.Running && model.ChatModelInstalled;
        // A short public reference lets the browser keep each person's conversation separate in a shared tab.
        var personId = await PersonalRecords.PersonId(db, User, ct);
        var person = await db.Set<Person>().Where(row => row.Id == personId).Select(row => new { row.PublicId, row.DisplayName }).SingleOrDefaultAsync(ct);
        var chosen = individual && personId is long id && await Profile(id, ct) is { } profile ? AzmPreferences.Voice(profile) : null;
        var emailReady = email.IsConfigured && personId is long owner &&
            await db.Users.AnyAsync(user => user.PersonId == owner && user.EmailConfirmed && user.Email != null, ct);
        return new AzmStatus(true, true, individual, ready, ready ? settings.ChatModel : null, voice.Ready,
            chosen is not null && voice.Voices?.Contains(chosen) == true ? chosen : voice.Voice, token,
            ready ? null : model.Error ?? $"The model {settings.ChatModel} is not installed in Ollama.",
            person?.PublicId.ToString("N")[..12], voice.Voices, FirstName(person?.DisplayName), voice.Problem, emailReady);
    }

    // "Samer Khasawneh" -> "Samer". Only the first word is used, for a short welcome.
    internal static string? FirstName(string? displayName) =>
        displayName?.Split(' ', StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries).FirstOrDefault() is { Length: > 0 and <= 40 } first
            ? first : null;

    // Sends one test email now, so the person can see that Azm's email notices reach them (SMTP).
    [HttpPost("email/test")]
    [EnableRateLimiting("azm")]
    public async Task<IActionResult> TestEmail(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long personId) return Unauthorized();
        if (!email.IsConfigured) return StatusCode(503, "Email is not set up on this server yet (SMTP settings are missing).");
        var address = await db.Users.AsNoTracking().Where(user => user.PersonId == personId && user.EmailConfirmed)
            .Select(user => user.Email).SingleOrDefaultAsync(ct);
        if (string.IsNullOrWhiteSpace(address)) return BadRequest("Verify your email address first. Azm only emails a verified address.");
        var name = FirstName(await db.Set<Person>().Where(row => row.Id == personId).Select(row => row.DisplayName).SingleOrDefaultAsync(ct));
        var message = AzmEmail.Compose(name, "Email notices are working", "This is a test from Azm. Your reminders and alerts will arrive here too.",
            email.WorkflowLink("/member/home"));
        var outcome = await email.Deliver(address, message.Subject, message.Text, ct, html: message.Html);
        return outcome == VerificationEmail.Outcome.Sent
            ? Ok(new { sent = true, to = AzmEmail.Mask(address) })
            : StatusCode(502, outcome == VerificationEmail.Outcome.Permanent
                ? "The email server refused this address."
                : "The email server did not accept the message. Check the SMTP settings and try again.");
    }

    [HttpPost("chat")]
    [EnableRateLimiting("azm")]
    [RequestSizeLimit(24_000)]
    public async Task<ActionResult<AzmChatResponse>> Chat(AzmChatRequest request, CancellationToken ct)
    {
        if (!settings.Enabled) return StatusCode(503, "Azm is turned off on this server.");
        if (string.IsNullOrWhiteSpace(request.Message)) return BadRequest("Write a message for Azm.");
        var caller = await Caller(request.Page, request.Client, ct);
        if (caller is null) return Unauthorized();
        var memory = caller.Individual && await Profile(caller.PersonId, ct) is { } profile
            ? AzmPreferences.Memory(profile).Select(item => item.Text).ToList() : [];

        // One answer uses one request from the monthly allowance (personal, or the organization's shared staff
        // allowance on workspace pages). Safety answers and Platform Admin work are never counted.
        var allowance = AzmAgent.IsCrisis(request.Message) || caller.Admin ? null : await Allowance(caller, ct);
        if (allowance is { } use && !await entitlements.TryUse(use.PersonId, use.OrganizationId, Entitlements.AzmRequest, 1, use.Limit, ct))
            return Entitlements.Limit(this, use.OrganizationId is null
                ? $"You've used this month's {use.Limit} Azm requests. They renew on the 1st, and everything else in DeepSprout keeps working."
                : $"Your organization has used this month's {use.Limit} shared Azm requests. They renew on the 1st.",
                use.OrganizationId is null ? "plus" : "growth");
        try
        {
            var reply = await agent.Reply(request, caller, memory, ct);
            // No answer from the local AI: the request is given back.
            if (allowance is { } used && reply.State == "unavailable")
                await entitlements.GiveBack(used.PersonId, used.OrganizationId, Entitlements.AzmRequest, 1, CancellationToken.None);
            return reply;
        }
        catch when (allowance is not null)
        {
            await entitlements.GiveBack(allowance.PersonId, allowance.OrganizationId, Entitlements.AzmRequest, 1, CancellationToken.None);
            throw;
        }
    }

    private sealed record AzmAllowance(long? PersonId, long? OrganizationId, int Limit);

    /// <summary>Whose allowance pays for a request: the organization's on staff and institution pages, otherwise the person's.</summary>
    private async Task<AzmAllowance> Allowance(AzmCaller caller, CancellationToken ct)
    {
        if (caller.Page is "staff" or "institution" &&
            (await entitlements.OrganizationsOf(caller.PersonId, ct)).FirstOrDefault(role => role.IsStaff) is { } staff)
            return new AzmAllowance(null, staff.OrganizationId, (await entitlements.OrganizationLimits(staff.OrganizationId, ct)).AzmRequestsPerMonth);
        return new AzmAllowance(caller.PersonId, null, (await entitlements.PersonalLimits(caller.PersonId, ct)).AzmRequestsPerMonth);
    }

    /// <summary>Reserves voice seconds for one person before audio work; returns null when the allowance is used up.</summary>
    private async Task<(long PersonId, int Limit)?> ReserveVoice(int seconds, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long personId) return null;
        var limit = (await entitlements.PersonalLimits(personId, ct)).AzmVoiceMinutesPerMonth * 60;
        return await entitlements.TryUse(personId, null, Entitlements.AzmVoiceSeconds, seconds, limit, ct) ? (personId, limit) : null;
    }

    private IActionResult VoiceLimit() => Entitlements.Limit(this,
        "You've used this month's Azm voice minutes. You can keep typing to Azm, and voice renews on the 1st.", "plus");

    // Settles a reservation to the measured length: the difference is given back (or the extra is added).
    private async Task SettleVoice(long personId, int reserved, int actual)
    {
        if (actual < reserved) await entitlements.GiveBack(personId, null, Entitlements.AzmVoiceSeconds, reserved - actual, CancellationToken.None);
        else if (actual > reserved) await entitlements.TryUse(personId, null, Entitlements.AzmVoiceSeconds, actual - reserved, int.MaxValue, CancellationToken.None);
    }

    // Length of a WAV answer from its header (data bytes / byte rate), rounded up to whole seconds.
    private static int WavSeconds(byte[] wav)
    {
        if (wav.Length < 44) return 0;
        var byteRate = BitConverter.ToInt32(wav, 28);
        return byteRate <= 0 ? 0 : (int)Math.Ceiling((wav.Length - 44) / (double)byteRate);
    }

    // The next action and suggestions shown when Azm opens. Built from records with plain queries (no model),
    // so it also works while the AI service is offline.
    [HttpPost("context")]
    [RequestSizeLimit(2_000)]
    public async Task<ActionResult<AzmContextResult>> Context(AzmContextRequest request, CancellationToken ct)
    {
        if (!settings.Enabled) return new AzmContextResult([], []);
        var caller = await Caller(request.Page, request.Client, ct);
        if (caller is null) return Unauthorized();
        return await tools.Context(caller, ct);
    }

    // ---- Voice ------------------------------------------------------------------------------------

    [HttpPost("transcribe")]
    [EnableRateLimiting("azm")]
    [RequestSizeLimit(3_000_000)]
    public async Task<IActionResult> Transcribe(CancellationToken ct)
    {
        var type = Request.ContentType?.Split(';')[0].Trim().ToLowerInvariant();
        if (type is null || !AudioTypes.Contains(type)) return StatusCode(415, "Send a short audio recording.");
        if (Request.ContentLength is 0) return BadRequest("The recording was empty.");
        // A recording is reserved at the longest the recorder allows (20 s, rounded up), then settled to the
        // length the audio service measured. A failed transcription gives everything back.
        const int Reserve = 30;
        if (await ReserveVoice(Reserve, ct) is not { } voice) return VoiceLimit();
        // The recording stays in memory and is passed straight to the local service; it is never written to disk.
        var transcript = await audio.Transcribe(Request.Body, type, ct);
        await SettleVoice(voice.PersonId, Reserve, transcript is null ? 0 : (int)Math.Ceiling(transcript.AudioSeconds));
        if (transcript is null) return StatusCode(503, "Voice input is unavailable right now. You can type instead.");
        return Ok(transcript);
    }

    [HttpPost("speak")]
    [EnableRateLimiting("azm")]
    [RequestSizeLimit(4_000)]
    public async Task<IActionResult> Speak(AzmSpeakRequest request, CancellationToken ct)
    {
        var text = request.Text.Trim();
        if (text.Length == 0) return BadRequest("Nothing to read aloud.");
        // A voice named in the request is only a preview from settings; otherwise the person's saved choice.
        var voice = request.Voice;
        if (voice is null && User.HasClaim(PersonalRecords.IndividualClaim, "true") &&
            await PersonalRecords.PersonId(db, User, ct) is long personId && await Profile(personId, ct) is { } profile)
            voice = AzmPreferences.Voice(profile);
        // Reserved from the text length (about 12 characters a second, at least 5 s), settled to the WAV length.
        var reserve = Math.Max(5, (int)Math.Ceiling(text.Length / 12.0));
        if (await ReserveVoice(reserve, ct) is not { } use) return VoiceLimit();
        var wav = await audio.Speak(text, ct, voice);
        await SettleVoice(use.PersonId, reserve, wav is null ? 0 : WavSeconds(wav));
        return wav is null ? StatusCode(503, "Azm's voice is unavailable right now.") : File(wav, "audio/wav");
    }

    // ---- Automations (saved only after the person confirms a card) ---------------------------------

    [HttpGet("automations")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    public async Task<IActionResult> Automations(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var profile = await Profile(personId, ct);
        if (profile is null) return NotFound();
        return Ok(new { items = AzmPreferences.Automations(profile), notify = AzmPreferences.Notify(profile), timeZone = AzmPreferences.Zone(profile).Id });
    }

    [HttpPost("automations")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    [RequestSizeLimit(2_000)]
    public async Task<IActionResult> CreateAutomation(AzmAutomationInput input, CancellationToken ct)
    {
        var limits = await PlanLimits(ct);
        return await WriteProfile((profile, now) =>
        {
            var days = AzmPreferences.SortDays(input.Days.Select(day => day.ToLowerInvariant()));
            var text = input.Text.Trim();
            var topic = input.Kind == "new-opportunity" ? input.Topic?.Trim() : null;
            if (AzmPreferences.Validate(input.Kind, text, days, input.Time, topic) is { } error) return BadRequest(error);
            var list = AzmPreferences.Automations(profile);
            if (list.Count >= AzmPreferences.MaxAutomations)
                return Conflict($"You can keep up to {AzmPreferences.MaxAutomations} automations. Delete one first.");
            var same = list.FirstOrDefault(item => item.Kind == input.Kind && item.Text == text && item.Time == input.Time &&
                item.Days.SequenceEqual(days));
            if (same is not null) return Ok(same);
            // Plan limits are checked under the profile lock, so two saves at once cannot both pass.
            if (PlanRefusal(limits, input.Kind, list) is { } refusal) return refusal;
            var automation = new AzmAutomation(Guid.NewGuid(), input.Kind, text, days, input.Time, topic, false, now, now);
            list.Add(automation);
            AzmPreferences.Save(profile, automations: list);
            db.Add(PersonalRecords.Audit(profile.PersonId, nameof(IndividualProfile), profile.Id, "AzmAutomationCreated",
                new { automation.Id, automation.Kind, automation.Days, automation.Time }, now));
            return Ok(automation);
        }, ct);
    }

    [HttpPatch("automations/{id:guid}")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    [RequestSizeLimit(2_000)]
    public async Task<IActionResult> ChangeAutomation(Guid id, AzmAutomationChange change, CancellationToken ct)
    {
        var limits = await PlanLimits(ct);
        return await WriteProfile((profile, now) =>
        {
            var list = AzmPreferences.Automations(profile);
            var index = list.FindIndex(item => item.Id == id);
            // Another person's automation id is simply not found in this person's list.
            if (index < 0) return NotFound();
            var current = list[index];
            var updated = current with
            {
                Paused = change.Paused ?? current.Paused,
                Text = change.Text?.Trim() ?? current.Text,
                Days = change.Days is null ? current.Days : AzmPreferences.SortDays(change.Days.Select(day => day.ToLowerInvariant())),
                Time = change.Time ?? current.Time
            };
            if (AzmPreferences.Validate(updated.Kind, updated.Text, updated.Days, updated.Time, updated.Topic) is { } error)
                return BadRequest(error);
            // Resuming a paused automation counts like adding one; editing or pausing is always allowed.
            if (current.Paused && !updated.Paused && PlanRefusal(limits, updated.Kind, list.Where(item => item.Id != id).ToList()) is { } refusal)
                return refusal;
            list[index] = updated;
            AzmPreferences.Save(profile, automations: list);
            return Ok(updated);
        }, ct);
    }

    // Plan limits for automations, or null while enforcement is off.
    private async Task<SubscriptionPlans.PersonalLimits?> PlanLimits(CancellationToken ct) =>
        entitlements.EnforcementEnabled && await PersonalRecords.PersonId(db, User, ct) is long personId
            ? await entitlements.PersonalLimits(personId, ct) : null;

    // Active reminders are counted; weekly summaries and opportunity alerts (smart automations) need Plus.
    private IActionResult? PlanRefusal(SubscriptionPlans.PersonalLimits? limits, string kind, List<AzmAutomation> others)
    {
        if (limits is null) return null;
        if (kind != "reminder" && !limits.SmartAutomations)
            return Entitlements.Limit(this, "Weekly summaries and opportunity alerts are part of DeepSprout Plus. Simple reminders stay available.", "plus");
        if (kind == "reminder" && others.Count(item => item.Kind == "reminder" && !item.Paused) >= limits.ActiveReminders)
            return Entitlements.Limit(this, $"Your {limits.Name} plan keeps {limits.ActiveReminders} active reminder{(limits.ActiveReminders == 1 ? "" : "s")}. Pause or delete one first.", "plus");
        return null;
    }

    [HttpDelete("automations/{id:guid}")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    public Task<IActionResult> DeleteAutomation(Guid id, CancellationToken ct) =>
        WriteProfile((profile, now) =>
        {
            var list = AzmPreferences.Automations(profile);
            if (list.RemoveAll(item => item.Id == id) == 0) return NotFound();
            AzmPreferences.Save(profile, automations: list);
            db.Add(PersonalRecords.Audit(profile.PersonId, nameof(IndividualProfile), profile.Id, "AzmAutomationDeleted", new { Id = id }, now));
            return NoContent();
        }, ct);

    [HttpPut("settings")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    [RequestSizeLimit(1_000)]
    public Task<IActionResult> SaveSettings(AzmNotifySettings input, CancellationToken ct) =>
        WriteProfile((profile, _) =>
        {
            if (!TimeOnly.TryParseExact(input.QuietFrom, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out TimeOnly _) ||
                !TimeOnly.TryParseExact(input.QuietTo, "HH:mm", CultureInfo.InvariantCulture, DateTimeStyles.None, out TimeOnly _) ||
                input.DailyLimit is < 1 or > 12)
                return BadRequest("Choose quiet hours like 22:00 to 07:00 and a daily limit from 1 to 12.");
            AzmPreferences.Save(profile, notify: input);
            return Ok(input);
        }, ct);

    [HttpPut("voice")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    [RequestSizeLimit(500)]
    public async Task<IActionResult> SaveVoice(AzmVoiceInput input, CancellationToken ct)
    {
        // Only a voice that is actually installed in the local audio service can be chosen.
        var installed = (await audio.Health(ct)).Voices ?? [];
        if (input.Voice is not null && !installed.Contains(input.Voice)) return BadRequest("Choose one of the installed voices.");
        return await WriteProfile((profile, _) =>
        {
            AzmPreferences.SaveVoice(profile, input.Voice);
            return Ok(new { voice = input.Voice });
        }, ct);
    }

    // ---- Memory (only what the person explicitly asked Azm to remember) ------------------------------

    [HttpGet("memory")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    public async Task<IActionResult> Memory(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var profile = await Profile(personId, ct);
        return profile is null ? NotFound() : Ok(new { items = AzmPreferences.Memory(profile) });
    }

    [HttpPost("memory")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    [RequestSizeLimit(1_000)]
    public Task<IActionResult> Remember(AzmMemoryInput input, CancellationToken ct) =>
        WriteProfile((profile, now) =>
        {
            var text = input.Text.Trim();
            if (text.Length is 0 or > 160) return BadRequest("Keep it to one short sentence.");
            var list = AzmPreferences.Memory(profile);
            if (list.Any(item => string.Equals(item.Text, text, StringComparison.OrdinalIgnoreCase))) return Ok(new { items = list });
            if (list.Count >= AzmPreferences.MaxMemory) return Conflict("Azm's memory is full. Forget something first.");
            list.Add(new AzmMemoryItem(Guid.NewGuid(), text, now));
            AzmPreferences.Save(profile, memory: list);
            return Ok(new { items = list });
        }, ct);

    [HttpDelete("memory/{id:guid}")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    public Task<IActionResult> Forget(Guid id, CancellationToken ct) =>
        WriteProfile((profile, _) =>
        {
            var list = AzmPreferences.Memory(profile);
            if (list.RemoveAll(item => item.Id == id) == 0) return NotFound();
            AzmPreferences.Save(profile, memory: list);
            return NoContent();
        }, ct);

    [HttpDelete("memory")]
    [Authorize(Policy = PersonalRecords.IndividualPolicy)]
    public Task<IActionResult> ForgetAll(CancellationToken ct) =>
        WriteProfile((profile, _) =>
        {
            AzmPreferences.Save(profile, memory: []);
            return NoContent();
        }, ct);

    // ---- Helpers ----------------------------------------------------------------------------------

    private Task<IndividualProfile?> Profile(long personId, CancellationToken ct) =>
        db.Set<IndividualProfile>().AsNoTracking().SingleOrDefaultAsync(row => row.PersonId == personId, ct);

    // Personal writes take the same per-person profile lock as every other personal writer.
    private async Task<IActionResult> WriteProfile(Func<IndividualProfile, DateTime, IActionResult> change, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var profile = await PersonalRecords.Lock(db, personId, ct);
        if (profile is null) return NotFound();
        var result = change(profile, PersonalRecords.Now(clock));
        if (result is ObjectResult { StatusCode: >= 400 } or StatusCodeResult { StatusCode: >= 400 }) return result;
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return result;
    }

    private async Task<AzmCaller?> Caller(string? page, AzmClientContext? client, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return null;
        var name = await db.Set<Person>().Where(person => person.Id == personId).Select(person => person.DisplayName).SingleAsync(ct);
        var now = PersonalRecords.Now(clock);
        var individual = User.HasClaim(PersonalRecords.IndividualClaim, "true");
        var admin = await PersonalRecords.PlatformAdminId(db, User, ct) is not null;
        var representative = await db.Set<OrganizationMember>().AnyAsync(row => row.PersonId == personId && row.Status == "Active", ct);
        var roles = await db.Set<StaffAppointment>().Where(row => row.PersonId == personId && row.Status == "Active")
            .Select(row => row.Role).Distinct().ToListAsync(ct);
        var student = await db.Set<InitiativeApplication>().AnyAsync(row => row.PersonId == personId && row.Status == "Accepted", ct);
        var pageKey = page is not null && KnownPages.Contains(page) ? page : "home";
        return new AzmCaller(personId, name.Split(' ')[0], individual, admin, representative, roles.Contains("Coach"),
            roles.Contains("Supervisor"), student, pageKey, client, HttpContext, now, RecoveryPlanRules.Today(now, RecoveryPlanRules.TimeZone));
    }
}
