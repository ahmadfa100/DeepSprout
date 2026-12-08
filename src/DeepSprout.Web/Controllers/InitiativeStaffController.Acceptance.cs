using System.Data;
using System.Security.Cryptography;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class InitiativeStaffController
{
    private const string WelcomeRoute = "~" + StaffInvitationMail.Path + "/{id:guid}";
    private const string LoginPath = "/src/pages/auth/login/login.html";
    private const string WelcomeView = "~/Views/Auth/StaffInvitation.cshtml";

    public sealed record InvitationForm(string? Token, string? Name, string? Password, string? ConfirmPassword, bool AcceptTerms, string? Code);
    public sealed record InvitationPage(Guid Id, string State, string? Email = null, string? Role = null,
        string? Institution = null, string? Scope = null, DateTime? Expires = null, string? Name = null, string? Error = null,
        string? Delivery = null);

    [AllowAnonymous]
    [HttpGet(WelcomeRoute)]
    public async Task<IActionResult> Welcome(Guid id, CancellationToken ct)
    {
        var token = ResumeToken(id);
        if (token is null) return Show(new(id, "Open"));
        var invite = await Lookup(id, token, ct);
        return invite is null ? Unavailable(id) : Show(await Describe(invite, ct));
    }

    [AllowAnonymous]
    [HttpPost(WelcomeRoute + "/review")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> ReviewInvitation(Guid id, [FromForm] InvitationForm input, CancellationToken ct)
    {
        if (await Lookup(id, input.Token, ct) is null) return Unavailable(id);
        Response.Cookies.Append("DeepSproutInvite", protection.CreateProtector(StaffInvitationMail.EventType, id.ToString())
            .Protect(input.Token!), ResumeCookie(id));
        return LocalRedirect(InvitationPath(id));
    }

    [AllowAnonymous]
    [HttpPost(WelcomeRoute + "/code")]
    [EnableRateLimiting("verification-confirm")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> SendInvitationCode(Guid id, [FromServices] EnrollmentEmail email, CancellationToken ct)
    {
        if (await Lookup(id, ResumeToken(id), ct) is not { } invite) return Unavailable(id);
        var page = await Describe(invite, ct);
        if (page.State is not ("New" or "Recover")) return Show(page);
        var browser = EnrollmentBrowser ?? Guid.NewGuid();
        Response.Cookies.Append("DeepSproutEnrollment", browser.ToString(), ResumeCookie(id));
        return Show(page with { Delivery = await email.Send(InvitationPath(id), invite.NormalizedEmail!, browser, ct) });
    }

    private Guid? EnrollmentBrowser => Guid.TryParse(Request.Cookies["DeepSproutEnrollment"], out var value) ? value : null;

    [AllowAnonymous]
    [HttpPost(WelcomeRoute + "/accept")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> AcceptInvitation(Guid id, [FromForm] InvitationForm input,
        [FromServices] JwtTokenService jwt, [FromServices] IWebHostEnvironment environment,
        [FromServices] EnrollmentEmail email, CancellationToken ct)
    {
        var token = ResumeToken(id);
        var candidate = await Lookup(id, token, ct);
        if (candidate is null) return Unavailable(id);
        var outdoor = candidate.ExperienceId != null;
        var target = outdoor
            ? await db.Experience.Where(row => row.Id == candidate.ExperienceId).Select(row => row.PublicId).SingleAsync(ct)
            : await db.Initiative.Where(row => row.Id == candidate.InitiativeId).Select(row => row.PublicId).SingleAsync(ct);
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var resource = await LockStaffResource(target, outdoor, null, ct);
            if (resource is null || await Lookup(id, token, ct, tracking: true) is not { } invite) return Unavailable(id);
            var now = PersonalRecords.Now(clock);
            if (!await Eligible(resource, now, ct)) return Unavailable(id);
            var page = await Describe(invite, ct);
            if (page.State is not ("New" or "Recover" or "Accept")) return Show(page);
            var account = await users.FindByEmailAsync(invite.NormalizedEmail!);
            var sessionStamp = User.FindFirst("security_stamp")?.Value;
            if (page.State == "Accept" && (account is null || !await db.Set<ApplicationUser>().AnyAsync(user =>
                    user.Id == account.Id && user.EmailConfirmed && user.SecurityStamp == sessionStamp, ct)))
                return Show(page with { State = "Switch", Error = "Your sign-in changed. Sign in again to accept this invitation." });
            if (await AcceptanceError(resource, invite, account?.PersonId, ct) is { } blocked)
                return Show(page with { Error = blocked });
            var name = input.Name?.Trim();
            if (page.State is "New" or "Recover")
            {
                page = page with { Name = name };
                if (string.IsNullOrWhiteSpace(name) || name.Length > 120)
                    return Show(page with { Error = "Enter your name (up to 120 characters)." });
                if (string.IsNullOrEmpty(input.Password) || input.Password != input.ConfirmPassword)
                    return Show(page with { Error = "Enter a password and confirm it with the same value." });
                if (!input.AcceptTerms) return Show(page with { Error = "Accept the Terms of Service and acknowledge the Privacy Policy." });
                if (!email.Verify(InvitationPath(id), invite.NormalizedEmail!, EnrollmentBrowser, input.Code))
                    return Show(page with { Error = "Enter the current verification code or request a new one." });
            }
            if (account is null)
            {
                if (await db.Person.AnyAsync(person => person.NormalizedEmail == invite.NormalizedEmail, ct))
                    return Show(page with { Error = "This email is already linked to a person. Contact DeepSprout support." });
                var person = new Person { DisplayName = name!, NormalizedEmail = invite.NormalizedEmail!,
                    Status = "Active", CreatedAtUtc = now, EmailVerifiedAtUtc = now };
                db.Add(person);
                await db.SaveChangesAsync(ct);
                account = new ApplicationUser { PersonId = person.Id, UserName = invite.NormalizedEmail,
                    Email = invite.NormalizedEmail, EmailConfirmed = true };
                var result = await users.CreateAsync(account, input.Password!);
                if (!result.Succeeded)
                    return Show(page with { Error = string.Join(" ", result.Errors.Select(error => error.Description)) });
                db.Add(PersonalRecords.AcceptTerms(person.Id, now));
            }
            else
            {
                var person = await db.Person.SingleOrDefaultAsync(row => row.Id == account.PersonId &&
                    row.Status == "Active" && row.NormalizedEmail == invite.NormalizedEmail, ct);
                if (person is null || invite.PersonId is long recipient && recipient != account.PersonId) return Unavailable(id);
                if (!account.EmailConfirmed)
                {
                    if (page.State != "Recover" || (await users.GetLoginsAsync(account)).Count != 0)
                        return Show(page with { Error = "Sign in with your linked provider and verify your email first." });
                    var recovered = await EnrollmentEmail.Recover(users, account, input.Password!);
                    if (!recovered.Succeeded)
                        return Show(page with { Error = string.Join(" ", recovered.Errors.Select(error => error.Description)) });
                    person.EmailVerifiedAtUtc = now;
                }
            }
            Activate(invite, account.PersonId, now);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            email.Consume(InvitationPath(id), invite.NormalizedEmail!, EnrollmentBrowser);
            await jwt.IssueCookie(Response, environment, account);
            Response.Cookies.Delete("DeepSproutInvite", ResumeCookie(id));
            Response.Cookies.Delete("DeepSproutEnrollment", ResumeCookie(id));
            var destination = outdoor ? $"supervisor/experiences?activity={target}" :
                $"{(invite.Role == "Coach" ? "mentor" : "supervisor")}/dashboard?initiative={target}";
            return LocalRedirect("/workspaces.html?partner=live#/" + destination);
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 or 1205 })
        {
            return Unavailable(id, "The account or invitation changed. Reopen the link to continue.");
        }
        catch (SqlException ex) when (ex.Number == 1205)
        {
            return Unavailable(id, "The invitation is being updated. Reopen the link to try again.");
        }
    }

    [HttpPost(WelcomeRoute + "/switch")]
    public IActionResult SwitchInvitationAccount(Guid id, [FromServices] IWebHostEnvironment environment)
    {
        Response.Cookies.Delete(JwtTokenService.CookieName(environment),
            new CookieOptions { Path = "/", Secure = !environment.IsDevelopment() });
        return LocalRedirect(LoginPath + "?returnUrl=" + Uri.EscapeDataString(InvitationPath(id)));
    }

    private async Task<StaffAppointment?> Lookup(Guid id, string? token, CancellationToken ct, bool tracking = false)
    {
        if (StaffInvitationMail.Hash(token) is not { } hash) return null;
        var query = tracking ? db.StaffAppointment.AsTracking() : db.StaffAppointment.AsNoTracking();
        var row = await query.SingleOrDefaultAsync(item => item.PublicId == id, ct);
        return row is { Status: "Pending", TokenHash: not null } && row.ExpiresAtUtc > PersonalRecords.Now(clock) &&
            CryptographicOperations.FixedTimeEquals(row.TokenHash, hash) ? row : null;
    }

    private async Task<InvitationPage> Describe(StaffAppointment invite, CancellationToken ct)
    {
        var account = await users.FindByEmailAsync(invite.NormalizedEmail!);
        var identified = long.TryParse(User.Identity?.Name, out var signer);
        var state = identified && signer != account?.Id ? "Switch" : account is null ? "New" :
            !account.EmailConfirmed && (await users.GetLoginsAsync(account)).Count == 0 ? "Recover" :
            !identified ? "SignIn" : account.EmailConfirmed ? "Accept" : "Verify";
        var details = invite.ExperienceId is long activity ? await OutdoorDisplay(activity, ct) :
            await InitiativeDisplay(invite.InitiativeId!.Value, ct);
        return new(invite.PublicId, state, account?.Email ?? invite.NormalizedEmail, invite.Role, details.Institution,
            details.Title, Utc(invite.ExpiresAtUtc));
    }

    private static string InvitationPath(Guid id) => $"{StaffInvitationMail.Path}/{id}";

    private CookieOptions ResumeCookie(Guid id) => new()
    {
        Path = InvitationPath(id), HttpOnly = true, Secure = Request.IsHttps,
        SameSite = SameSiteMode.Lax, MaxAge = TimeSpan.FromMinutes(30), IsEssential = true
    };

    private string? ResumeToken(Guid id)
    {
        if (!Request.Cookies.TryGetValue("DeepSproutInvite", out var value)) return null;
        try { return protection.CreateProtector(StaffInvitationMail.EventType, id.ToString()).Unprotect(value); }
        catch (CryptographicException) { return null; }
    }

    private IActionResult Unavailable(Guid id, string? message = null) => Show(new(id, "Unavailable", Error: message));

    private ViewResult Show(InvitationPage page)
    {
        Response.Headers["Referrer-Policy"] = "no-referrer";
        return base.View(WelcomeView, page);
    }
}
