using System.ComponentModel.DataAnnotations;
using System.Data;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class AccountController
{
    private const string RecoveryEmailPath = "/account/recover-email";

    public sealed record RecoverEmailForm([EmailAddress, MaxLength(256)] string? Email, string? Code,
        string? Password, string? ConfirmPassword);

    [AllowAnonymous]
    [HttpGet(RecoveryEmailPath)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult RecoverUnconfirmedEmail() => RecoveryEmailView(null);

    [AllowAnonymous]
    [HttpPost(RecoveryEmailPath + "/code")]
    [EnableRateLimiting("verification-confirm")]
    [RequestSizeLimit(8192)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> SendRecoveryEmail([FromForm] RecoverEmailForm form, [FromServices] EnrollmentEmail proof, CancellationToken ct)
    {
        if (!ModelState.IsValid || string.IsNullOrWhiteSpace(form.Email)) return RecoveryEmailView("Enter your email address.");
        var account = await users.FindByEmailAsync(form.Email);
        if (account is { EmailConfirmed: false } && (await users.GetLoginsAsync(account)).Count == 0 &&
            await db.Person.AnyAsync(row => row.Id == account.PersonId && row.Status == "Active", ct))
        {
            var browser = RecoveryBrowser ?? Guid.NewGuid();
            Response.Cookies.Append("DeepSproutRecovery", browser.ToString(), RecoveryCookie());
            await proof.Send(RecoveryEmailPath, account.NormalizedEmail!, browser, ct);
        }
        return RecoveryEmailView("If an unconfirmed account uses this email, check your inbox for the code.", form.Email);
    }

    [AllowAnonymous]
    [HttpPost(RecoveryEmailPath)]
    [RequestSizeLimit(8192)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> RecoverUnconfirmedEmail([FromForm] RecoverEmailForm form,
        [FromServices] EnrollmentEmail proof, CancellationToken ct)
    {
        var email = users.NormalizeEmail(form.Email);
        if (!ModelState.IsValid || string.IsNullOrWhiteSpace(email) || string.IsNullOrEmpty(form.Password) || form.Password != form.ConfirmPassword)
            return RecoveryEmailView("Enter your email and matching passwords.", form.Email);
        if (!proof.Verify(RecoveryEmailPath, email, RecoveryBrowser, form.Code))
            return RecoveryEmailView("Enter the current verification code or request a new one.", form.Email);
        try
        {
            await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
            var account = await users.FindByEmailAsync(email);
            if (account is not { EmailConfirmed: false } || (await users.GetLoginsAsync(account)).Count != 0)
                return RecoveryEmailView("This recovery is unavailable. Sign in to your existing account.", form.Email);
            var person = await db.Person.SingleOrDefaultAsync(row => row.Id == account.PersonId && row.NormalizedEmail == email &&
                row.Status == "Active", ct);
            if (person is null) return RecoveryEmailView("This account is unavailable.", form.Email);
            var result = await EnrollmentEmail.Recover(users, account, form.Password);
            if (!result.Succeeded) return RecoveryEmailView(string.Join(" ", result.Errors.Select(error => error.Description)), form.Email);
            person.EmailVerifiedAtUtc = DateTime.UtcNow;
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            proof.Consume(RecoveryEmailPath, email, RecoveryBrowser);
            Response.Cookies.Delete("DeepSproutRecovery", RecoveryCookie());
            return await CompleteSignIn(account, "");
        }
        catch (SqlException ex) when (ex.Number == 1205)
        {
            return RecoveryEmailView("This account changed. Try signing in or request a new code.", form.Email);
        }
        catch (DbUpdateException ex) when (ex is DbUpdateConcurrencyException || ex.InnerException is SqlException { Number: 1205 })
        {
            return RecoveryEmailView("This account changed. Try signing in or request a new code.", form.Email);
        }
    }

    private Guid? RecoveryBrowser => Guid.TryParse(Request.Cookies["DeepSproutRecovery"], out var id) ? id : null;
    private CookieOptions RecoveryCookie() => new() { Path = RecoveryEmailPath, HttpOnly = true, Secure = Request.IsHttps,
        SameSite = SameSiteMode.Lax, MaxAge = TimeSpan.FromMinutes(30), IsEssential = true };

    private ViewResult RecoveryEmailView(string? message, string? email = null)
    {
        ViewData["Email"] = email;
        return View("~/Views/Auth/RecoverEmail.cshtml", message);
    }
}
