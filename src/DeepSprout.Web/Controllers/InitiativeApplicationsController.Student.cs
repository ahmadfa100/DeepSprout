using System.ComponentModel.DataAnnotations;
using System.Data;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Cryptography;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class InitiativeApplicationsController
{
    private const string StudentLinkResource = "institution.InitiativeStudentLink";
    private const string StudentEntry = "/account/student-application";
    private const string StudentRoute = "~" + StudentEntry + "/{id:guid}";
    private const string StudentHome = "/workspaces.html?partner=live#/student/dashboard?initiative=";

    public sealed record StudentForm(string? Token, [EmailAddress, MaxLength(256)] string? Email, [MaxLength(120)] string? Name,
        string? Password, string? ConfirmPassword, string? Code, bool AcceptTerms,
        Guid RequestId, int Revision, int Age, string? Mode, [MaxLength(400)] string? Motivation, bool Consent, bool MeetsRequirements);

    public sealed record StudentPage(Guid Id, string State, int Revision = 0, string? Organizer = null,
        InitiativeDraft? Terms = null, string? Email = null, string? Message = null, StudentForm? Input = null, string? Mode = null);

    [HttpPost("owned/{id:guid}/student-link/{operation:regex(^(issue|revoke)$)}")]
    public async Task<IActionResult> ChangeStudentLink(Guid id, string operation, [FromServices] IDataProtectionProvider protection, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await InitiativeTerms.Lock(db, id).AsNoTracking().SingleOrDefaultAsync(ct);
        if (initiative is null || !await InstitutionAccess.VerifiedInstitutions(db, actor)
            .AnyAsync(org => org.Id == initiative.InstitutionId, ct)) return NotFound();
        var revision = await CurrentTerms(initiative, ct);
        var now = PersonalRecords.Now(clock);
        if (operation == "issue" && !StudentApplicationsOpen(initiative, revision, now))
            return Conflict("Open applications before creating a Student application link.");
        var entry = new AuditEvent { ResourceKind = StudentLinkResource, ResourceId = initiative.Id, ActorPersonId = actor,
            ActorCapacity = "Representative", Action = operation == "issue" ? "Issued" : "Revoked", AtUtc = now, CreatedAtUtc = now };
        db.Add(entry);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        if (operation == "revoke") return Ok(new { revoked = true });
        var ends = new[] { now.AddDays(7), revision!.ApplicationClosesAtUtc!.Value, revision.EndsAtUtc }.Min();
        var token = protection.CreateProtector(StudentLinkResource, id.ToString()).ToTimeLimitedDataProtector()
            .Protect($"{entry.Id}:{revision.Id}", new DateTimeOffset(DateTime.SpecifyKind(ends, DateTimeKind.Utc)));
        return Ok(new { path = $"{StudentEntry}/{id}#token={token}", expiresAtUtc = ends });
    }

    [AllowAnonymous]
    [HttpGet(StudentRoute)]
    public async Task<IActionResult> StudentApplication(Guid id, [FromServices] IDataProtectionProvider protection,
        [FromServices] UserManager<ApplicationUser> users, CancellationToken ct)
    {
        var token = StudentToken(id);
        if (token is null) return StudentView(new(id, "Open"));
        var initiative = await db.Initiative.AsNoTracking().SingleOrDefaultAsync(row => row.PublicId == id, ct);
        return StudentView(await StudentDetails(id, initiative, token, protection, users, ct));
    }

    [AllowAnonymous]
    [HttpPost(StudentRoute + "/review")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> ReviewStudentLink(Guid id, [FromForm] StudentForm input,
        [FromServices] IDataProtectionProvider protection, [FromServices] UserManager<ApplicationUser> users, CancellationToken ct)
    {
        var initiative = await db.Initiative.AsNoTracking().SingleOrDefaultAsync(row => row.PublicId == id, ct);
        var page = await StudentDetails(id, initiative, input.Token, protection, users, ct);
        if (page.State == "Unavailable") return StudentView(page);
        Response.Cookies.Append("DeepSproutStudentLink", input.Token!, StudentCookie(id));
        return LocalRedirect($"{StudentEntry}/{id}");
    }

    [AllowAnonymous]
    [HttpPost(StudentRoute + "/code")]
    [EnableRateLimiting("verification-confirm")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> SendStudentCode(Guid id, [FromForm] StudentForm input,
        [FromServices] IDataProtectionProvider protection, [FromServices] UserManager<ApplicationUser> users,
        [FromServices] EnrollmentEmail proof, CancellationToken ct)
    {
        var initiative = await db.Initiative.AsNoTracking().SingleOrDefaultAsync(row => row.PublicId == id, ct);
        var page = await StudentDetails(id, initiative, StudentToken(id), protection, users, ct);
        if (page.State != "Enroll") return StudentView(page);
        var email = users.NormalizeEmail(input.Email);
        if (string.IsNullOrWhiteSpace(email)) return StudentView(page with { Message = "Enter your email address." });
        var account = await users.FindByEmailAsync(email);
        if (account?.EmailConfirmed == true || account is not null && (await users.GetLoginsAsync(account)).Count != 0)
            return StudentView(page with { Email = input.Email, Message = "Sign in to your existing account to continue." });
        var browser = StudentBrowser ?? Guid.NewGuid();
        Response.Cookies.Append("DeepSproutStudentBrowser", browser.ToString(), StudentCookie(id));
        return StudentView(page with { Email = input.Email, Message = await proof.Send(StudentScope(id), email, browser, ct) });
    }

    [AllowAnonymous]
    [HttpPost(StudentRoute + "/apply")]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> ApplyFromStudentLink(Guid id, [FromForm] StudentForm input,
        [FromServices] IDataProtectionProvider protection, [FromServices] UserManager<ApplicationUser> users,
        [FromServices] EnrollmentEmail proof, [FromServices] JwtTokenService jwt,
        [FromServices] IWebHostEnvironment environment, CancellationToken ct)
    {
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var initiative = await InitiativeTerms.Lock(db, id).AsNoTracking().SingleOrDefaultAsync(ct);
            var page = await StudentDetails(id, initiative, StudentToken(id), protection, users, ct);
            if (page.State is not ("Enroll" or "Apply")) return StudentView(page);
            IActionResult Error(string message) => StudentView(page with { Message = message,
                Email = page.Email ?? input.Email, Input = input with { Password = null, ConfirmPassword = null, Code = null } });
            if (input.RequestId == Guid.Empty || input.Age is < 1 or > 120) return Error("Enter a valid age.");
            var now = PersonalRecords.Now(clock);
            var actor = await PersonalRecords.PersonId(db, User, ct);
            ApplicationUser? account = null;
            if (page.State == "Enroll")
            {
                var email = users.NormalizeEmail(input.Email);
                var name = input.Name?.Trim();
                if (string.IsNullOrWhiteSpace(email) || string.IsNullOrWhiteSpace(name) ||
                    string.IsNullOrEmpty(input.Password) || input.Password != input.ConfirmPassword || !input.AcceptTerms)
                    return Error("Enter your name, email and matching passwords and accept the account terms.");
                if (!proof.Verify(StudentScope(id), email, StudentBrowser, input.Code))
                    return Error("Enter the current verification code or request a new one.");
                account = await users.FindByEmailAsync(email);
                if (account is null)
                {
                    if (await db.Person.AnyAsync(person => person.NormalizedEmail == email, ct))
                        return Error("This email is linked to a person. Contact DeepSprout support.");
                    var person = new Person { DisplayName = name, NormalizedEmail = email, Status = "Active", CreatedAtUtc = now,
                        EmailVerifiedAtUtc = now };
                    db.Add(person);
                    await db.SaveChangesAsync(ct);
                    account = new ApplicationUser { UserName = email, Email = email, PersonId = person.Id, EmailConfirmed = true };
                    var created = await users.CreateAsync(account, input.Password);
                    if (!created.Succeeded) return Error(string.Join(" ", created.Errors.Select(error => error.Description)));
                    db.Add(PersonalRecords.AcceptTerms(person.Id, now));
                }
                else
                {
                    if (account.EmailConfirmed || (await users.GetLoginsAsync(account)).Count != 0)
                        return Error("Sign in to your existing account to continue.");
                    if (await db.Person.SingleOrDefaultAsync(row => row.Id == account.PersonId && row.Status == "Active" &&
                        row.NormalizedEmail == email, ct) is not { } person) return Error("This account is unavailable.");
                    var recovered = await EnrollmentEmail.Recover(users, account, input.Password);
                    if (!recovered.Succeeded) return Error(string.Join(" ", recovered.Errors.Select(error => error.Description)));
                    person.EmailVerifiedAtUtc = now;
                }
                actor = account.PersonId;
            }
            if (actor is null) return Unauthorized();
            var result = await SubmitApplication(initiative!, actor.Value, new(input.RequestId, input.Revision, input.Age, input.Mode,
                input.Motivation, input.Consent, input.MeetsRequirements), "Student", ct);
            if (result is not OkObjectResult) return Error((result as ObjectResult)?.Value as string ?? "This application is unavailable.");
            await transaction.CommitAsync(ct);
            if (account is not null)
            {
                proof.Consume(StudentScope(id), account.NormalizedEmail!, StudentBrowser);
                await jwt.IssueCookie(Response, environment, account);
            }
            Response.Cookies.Delete("DeepSproutStudentLink", StudentCookie(id));
            Response.Cookies.Delete("DeepSproutStudentBrowser", StudentCookie(id));
            return LocalRedirect(StudentHome + id);
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 or 1205 })
        {
            return StudentView(new(id, "Retry", Message: "The account or application changed. Sign in or reopen the link to continue."));
        }
        catch (SqlException ex) when (ex.Number == 1205)
        {
            return StudentView(new(id, "Retry", Message: "The application is being updated. Reopen the link to try again."));
        }
    }

    private async Task<StudentPage> StudentDetails(Guid id, Initiative? initiative, string? token, IDataProtectionProvider protection,
        UserManager<ApplicationUser> users, CancellationToken ct)
    {
        long? version = initiative?.CurrentRevisionId;
        if (token is not { Length: > 0 and <= 512 } || initiative is null || version is null) return new(id, "Unavailable");
        string link;
        try { link = protection.CreateProtector(StudentLinkResource, id.ToString()).ToTimeLimitedDataProtector().Unprotect(token); }
        catch (CryptographicException) { return new(id, "Unavailable"); }
        var latest = await db.AuditEvent.AsNoTracking().Where(row => row.ResourceKind == StudentLinkResource && row.ResourceId == initiative.Id)
            .OrderByDescending(row => row.Id).Select(row => new { row.Id, row.Action }).FirstOrDefaultAsync(ct);
        if (latest?.Action != "Issued" || link != $"{latest.Id}:{version}") return new(id, "Unavailable");
        var terms = await CurrentTerms(initiative, ct);
        var organizer = await db.Organization.AsNoTracking().Where(row => row.Id == initiative.InstitutionId &&
            row.Kind == "Institution" && row.Status == "Verified").Select(row => row.Name).SingleOrDefaultAsync(ct);
        var draft = InitiativeTerms.Read(terms?.PublishedSnapshotJson);
        if (!StudentApplicationsOpen(initiative, terms, PersonalRecords.Now(clock)) || draft is null || organizer is null)
            return new(id, "Unavailable");
        if (User.Identity?.IsAuthenticated != true) return new(id, "Enroll", terms!.RevisionNo, organizer, draft, Mode: terms.ParticipationMode);
        var identity = User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value is { } userId ? await users.FindByIdAsync(userId) : null;
        return new(id, identity?.EmailConfirmed == true ? "Apply" : "Verify", terms!.RevisionNo, organizer, draft, identity?.Email,
            Mode: terms.ParticipationMode);
    }

    private static bool StudentApplicationsOpen(Initiative initiative, InitiativeRevision? revision, DateTime now) =>
        initiative.Status == "Published" && revision is not null && revision.EndsAtUtc > now &&
        revision.ApplicationOpensAtUtc <= now && revision.ApplicationClosesAtUtc > now;

    private string? StudentToken(Guid id) => Request.Cookies["DeepSproutStudentLink"];
    private Guid? StudentBrowser => Guid.TryParse(Request.Cookies["DeepSproutStudentBrowser"], out var browser) ? browser : null;
    private static string StudentScope(Guid id) => $"{StudentEntry}/{id}";
    private CookieOptions StudentCookie(Guid id) => new() { Path = StudentScope(id), HttpOnly = true, Secure = Request.IsHttps,
        SameSite = SameSiteMode.Lax, MaxAge = TimeSpan.FromMinutes(30), IsEssential = true };

    private ViewResult StudentView(StudentPage page)
    {
        Response.Headers["Referrer-Policy"] = "no-referrer";
        return View("~/Views/Auth/StudentApplication.cshtml", page);
    }
}
