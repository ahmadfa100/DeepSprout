using System.IdentityModel.Tokens.Jwt;
using System.Text;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace DeepSprout.Web.Controllers;

// Email confirmation. One email carries a six-digit code (for this browser) and a link (for any device).
// Both use Identity's built-in token providers, so nothing extra is stored in the database.
public sealed partial class AccountController
{
    internal const string EmailVerificationPath = "/account/verify-email";
    private const string EmailCodePurpose = "ConfirmEmailCode";
    private static readonly TimeSpan ResendCooldown = TimeSpan.FromSeconds(60);

    [Authorize]
    [HttpGet(EmailVerificationPath)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> VerifyEmail(bool partner, CancellationToken ct)
    {
        var user = await CurrentIdentity();
        if (user is null) return Challenge();
        partner = partner || await IsPartnerApplicant(user, ct);
        if (user.EmailConfirmed)
        {
            // A staff invitee returns to their pending invitation once the mailbox is proven.
            if (await PendingInvitation(user, ct) is { } invitation)
                return VerificationView("confirmed", user, partner, continuePath: StaffInvitationMail.Path + "/" + invitation);
            if (partner) return LocalRedirect(PartnerController.ApplicationPath);
            return VerificationView("confirmed", user, partner, continuePath: await IndividualDestination(user, ct));
        }
        if (await NeedsStaffCredentialRecovery(user, ct))
            return LocalRedirect(RecoveryEmailPath);
        return VerificationView("verify", user, partner, TempData["VerificationDelivery"] as string);
    }

    [Authorize]
    [HttpPost(EmailVerificationPath)]
    [EnableRateLimiting("verification-email")]
    public async Task<IActionResult> ResendVerification(bool partner, CancellationToken ct)
    {
        var user = await CurrentIdentity();
        if (user is null) return Challenge();
        if (!user.EmailConfirmed && !await NeedsStaffCredentialRecovery(user, ct))
            TempData["VerificationDelivery"] = await DeliverVerification(user, ct);
        return LocalRedirect(EmailVerificationPath + (partner ? "?partner=true" : ""));
    }

    [Authorize]
    [HttpPost(EmailVerificationPath + "/code")]
    [RequestSizeLimit(8192)]
    [EnableRateLimiting("verification-code")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> VerifyEmailCode(string? code, bool partner, CancellationToken ct)
    {
        var user = await CurrentIdentity();
        if (user is null) return Challenge();
        if (user.EmailConfirmed) return LocalRedirect(EmailVerificationPath + (partner ? "?partner=true" : ""));
        if (await NeedsStaffCredentialRecovery(user, ct)) return LocalRedirect(RecoveryEmailPath);

        code = new string((code ?? "").Where(char.IsDigit).ToArray());
        if (code.Length != 6 || !await users.VerifyUserTokenAsync(user, TokenOptions.DefaultEmailProvider, EmailCodePurpose, code))
        {
            ViewData["CodeError"] = "That code is incorrect or has expired. Check the latest email or send a new code.";
            return VerificationView("verify", user, partner || await IsPartnerApplicant(user, ct));
        }
        if (!await MarkEmailConfirmed(user, ct))
        {
            ViewData["CodeError"] = "Your email could not be confirmed. Try again.";
            return VerificationView("verify", user, partner);
        }
        return LocalRedirect(EmailVerificationPath + (partner ? "?partner=true" : ""));
    }

    [AllowAnonymous]
    [HttpGet("/account/confirm-email")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult ConfirmEmail() => VerificationView("confirm");

    [AllowAnonymous]
    [HttpPost("/account/confirm-email")]
    [RequestSizeLimit(8192)]
    [EnableRateLimiting("verification-confirm")]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> ConfirmEmail(long userId, string? token, CancellationToken ct)
    {
        if (userId <= 0 || string.IsNullOrEmpty(token) || token.Length > 2048)
            return VerificationView("invalid");
        string decoded;
        try { decoded = Encoding.UTF8.GetString(WebEncoders.Base64UrlDecode(token)); }
        catch (FormatException) { return VerificationView("invalid"); }

        var user = await users.FindByIdAsync(userId.ToString());
        if (user is null || !await users.VerifyUserTokenAsync(user, users.Options.Tokens.EmailConfirmationTokenProvider,
                UserManager<ApplicationUser>.ConfirmEmailTokenPurpose, decoded))
            return VerificationView("invalid");
        if (!user.EmailConfirmed && await NeedsStaffCredentialRecovery(user, ct)) return LocalRedirect(RecoveryEmailPath);
        if (!user.EmailConfirmed && !await MarkEmailConfirmed(user, ct)) return VerificationView("invalid");
        return VerificationView("confirmed", continuePath: User.Identity?.IsAuthenticated == true ? EmailVerificationPath :
            LoginPath + "?returnUrl=" + Uri.EscapeDataString(EmailVerificationPath));
    }

    // Sets EmailConfirmed through Identity and mirrors it on the V5 Person in one transaction.
    private async Task<bool> MarkEmailConfirmed(ApplicationUser user, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var person = await db.Person.FromSqlInterpolated(
            $"SELECT * FROM [iam].[Person] WITH (UPDLOCK) WHERE [Id] = {user.PersonId}").SingleOrDefaultAsync(ct);
        if (person?.Status != "Active" || person.NormalizedEmail != user.NormalizedEmail) return false;
        var token = await users.GenerateEmailConfirmationTokenAsync(user);
        if (!(await users.ConfirmEmailAsync(user, token)).Succeeded) return false;
        person.EmailVerifiedAtUtc = DateTime.UtcNow;
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return true;
    }

    private async Task<ApplicationUser?> CurrentIdentity() =>
        User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value is { } id ? await users.FindByIdAsync(id) : null;

    // Earlier invitations could create a password before proving the email. The legacy confirmation link
    // cannot activate that credential. Institution applications and existing individual signups keep their flow.
    private async Task<bool> NeedsStaffCredentialRecovery(ApplicationUser user, CancellationToken ct) =>
        !user.EmailConfirmed && await db.Person.AnyAsync(person => person.Id == user.PersonId && person.IndividualEnabledAtUtc == null, ct) &&
        await db.StaffAppointment.AnyAsync(item => item.NormalizedEmail == user.NormalizedEmail, ct) &&
        !await db.VerificationCase.AnyAsync(item => item.ApplicantPersonId == user.PersonId && item.Kind == "Institution", ct) &&
        (await users.GetLoginsAsync(user)).Count == 0;

    // Returns "sent", "failed", "unavailable" or "cooldown". "sent" means the SMTP server accepted the message.
    private Task<string> DeliverVerification(ApplicationUser user, CancellationToken ct) =>
        SendVerification(users, verificationEmail, cache, user, ct);

    // Shared with staff invitation acceptance: a new invitee proves the mailbox with this code or link.
    internal static async Task<string> SendVerification(UserManager<ApplicationUser> users, VerificationEmail verificationEmail,
        IMemoryCache cache, ApplicationUser user, CancellationToken ct)
    {
        if (!verificationEmail.IsConfigured) return "unavailable";
        var cooldownKey = "verification-sent:" + user.Id;
        if (cache.TryGetValue(cooldownKey, out _)) return "cooldown";

        var code = await users.GenerateUserTokenAsync(user, TokenOptions.DefaultEmailProvider, EmailCodePurpose);
        var token = await users.GenerateEmailConfirmationTokenAsync(user);
        var encoded = WebEncoders.Base64UrlEncode(Encoding.UTF8.GetBytes(token));
        if (!await verificationEmail.Send(user.Email!, user.Id, encoded, code, ct)) return "failed";
        cache.Set(cooldownKey, DateTime.UtcNow, ResendCooldown);
        return "sent";
    }

    private int CooldownSeconds(ApplicationUser user) =>
        cache.TryGetValue("verification-sent:" + user.Id, out DateTime sentAt)
            ? Math.Max(0, (int)Math.Ceiling((sentAt + ResendCooldown - DateTime.UtcNow).TotalSeconds)) : 0;

    // A Partner applicant has no Individual profile, or already has an Institution application.
    private async Task<bool> IsPartnerApplicant(ApplicationUser user, CancellationToken ct) =>
        await db.Person.AnyAsync(person => person.Id == user.PersonId && person.IndividualEnabledAtUtc == null, ct) ||
        await db.VerificationCase.AnyAsync(row => row.Kind == "Institution" && row.ApplicantPersonId == user.PersonId, ct);

    private async Task<Guid?> PendingInvitation(ApplicationUser user, CancellationToken ct)
    {
        var now = DateTime.UtcNow;
        var id = await db.StaffAppointment.AsNoTracking()
            .Where(row => row.Status == "Pending" && row.NormalizedEmail == user.NormalizedEmail && row.ExpiresAtUtc > now)
            .OrderByDescending(row => row.Id).Select(row => (Guid?)row.PublicId).FirstOrDefaultAsync(ct);
        return id;
    }

    private async Task<string> IndividualDestination(ApplicationUser user, CancellationToken ct) =>
        await db.Set<IndividualProfile>().AnyAsync(profile => profile.PersonId == user.PersonId &&
            (profile.OnboardingStage == "Started" || profile.OnboardingStage == "QuickSetup" || profile.OnboardingStage == "Story"), ct)
            ? OnboardingPath : DefaultDestination;

    private ViewResult VerificationView(string state, ApplicationUser? user = null, bool partner = false,
        string? delivery = null, string? continuePath = null)
    {
        Response.Headers["Referrer-Policy"] = "no-referrer";
        ViewData["State"] = state;
        ViewData["Delivery"] = delivery ?? (verificationEmail.IsConfigured ? null : "unavailable");
        ViewData["Email"] = user?.Email;
        ViewData["Partner"] = partner;
        ViewData["Cooldown"] = user is null ? 0 : CooldownSeconds(user);
        ViewData["ContinuePath"] = continuePath;
        return View("~/Views/Auth/VerifyEmail.cshtml");
    }
}
