using System.ComponentModel.DataAnnotations;
using System.IdentityModel.Tokens.Jwt;
using System.Security.Claims;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Web.Account;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class AccountController
{
    private const string GoogleCompletePath = "/account/google/complete";
    private const string GoogleLinkPath = "/account/google/link";
    private const string ProfilePath = "/account/profile";

    [HttpPost("/account/google/start")]
    [AllowAnonymous]
    public async Task<IActionResult> GoogleStart(bool partner, string? returnUrl)
    {
        if (!google.CanStart(Request)) return RedirectToAction(nameof(GoogleUnavailable));
        if (User.Identity?.IsAuthenticated == true) return LocalRedirect(ProfilePath);
        await HttpContext.SignOutAsync(GoogleSignIn.External);
        var destination = SafeReturnUrl(returnUrl, "");
        partner |= destination is EmailVerificationPath or PartnerController.ApplicationPath;
        return GoogleChallenge(partner, destination);
    }

    [HttpGet("/account/google/unavailable")]
    [AllowAnonymous]
    public async Task<IActionResult> GoogleUnavailable()
    {
        await HttpContext.SignOutAsync(GoogleSignIn.External);
        TempData["GoogleNotice"] = "Google sign-in could not be completed. Try again or use your DeepSprout password.";
        return LocalRedirect(User.Identity?.IsAuthenticated == true ? ProfilePath : LoginPath);
    }

    [HttpGet(GoogleCompletePath)]
    [AllowAnonymous]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GoogleComplete()
    {
        var account = await ReadGoogleAccount();
        if (account is null) return await GoogleUnavailable();
        if (account.LinkSession is not null)
        {
            var current = await LinkOwner(account);
            if (current is null) return await GoogleUnavailable();
            if (!string.Equals(current.NormalizedEmail, users.NormalizeEmail(account.Email), StringComparison.Ordinal))
                return await LinkFailed("Choose the Google account that uses your DeepSprout email address.");
            return GoogleCompletionView(account, "link");
        }
        if (User.Identity?.IsAuthenticated == true) return await GoogleUnavailable();

        var linked = await users.FindByLoginAsync(GoogleSignIn.Provider, account.Subject);
        if (linked is not null)
        {
            if (!await CanUseExternalSignIn(linked)) return await GoogleUnavailable();
            await HttpContext.SignOutAsync(GoogleSignIn.External);
            return await CompleteSignIn(linked, GoogleDestination(account));
        }
        if (await EmailInUse(account.Email))
            return await GoogleAccountExists(account);
        return GoogleCompletionView(account, "register");
    }

    [HttpPost("/account/google/connect")]
    [AllowAnonymous]
    [RequestSizeLimit(8192)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GoogleConnectExisting(string? password)
    {
        var account = await ReadGoogleAccount();
        if (account is null || account.LinkSession is not null || User.Identity?.IsAuthenticated == true)
            return await GoogleUnavailable();

        var user = await users.FindByEmailAsync(account.Email);
        if (user is null || !await CanUseExternalSignIn(user) || !await users.HasPasswordAsync(user))
            return await GoogleUnavailable();

        if (!await CheckLinkPassword(user, password))
            return GoogleCompletionView(account, "connect");
        if (!(await users.ResetAccessFailedCountAsync(user)).Succeeded)
            return await GoogleUnavailable();

        var error = await SaveGoogleLink(account, user);
        await HttpContext.SignOutAsync(GoogleSignIn.External);
        if (error is not null)
        {
            ViewData["GoogleLinkError"] = error;
            return GoogleCompletionView(account, "existing");
        }

        return await CompleteSignIn(user, GoogleDestination(account));
    }

    [HttpPost(GoogleCompletePath)]
    [AllowAnonymous]
    [RequestSizeLimit(8192)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> GoogleRegister([Bind(nameof(GoogleCompletionViewModel.DisplayName), nameof(GoogleCompletionViewModel.AcceptTerms))]
        GoogleCompletionViewModel model)
    {
        var account = await ReadGoogleAccount();
        if (account is null || account.LinkSession is not null || User.Identity?.IsAuthenticated == true)
            return await GoogleUnavailable();
        model.DisplayName = model.DisplayName?.Trim() ?? "";
        if (model.DisplayName.Length < 2) ModelState.AddModelError(nameof(model.DisplayName), "Enter your full name.");
        if (!ModelState.IsValid) return GoogleCompletionView(account, "register", model);
        if (await EmailInUse(account.Email) || await users.FindByLoginAsync(GoogleSignIn.Provider, account.Subject) is not null)
            return await GoogleAccountExists(account);

        var now = DateTime.UtcNow;
        var confirmedAt = account.GoogleControlsEmail ? (DateTime?)now : null;
        await using var transaction = await db.Database.BeginTransactionAsync();
        try
        {
            var person = NewPerson(model.DisplayName, users.NormalizeEmail(account.Email), account.Partner, now);
            person.EmailVerifiedAtUtc = confirmedAt;
            db.Person.Add(person);
            await db.SaveChangesAsync();

            var user = new ApplicationUser
            {
                PersonId = person.Id, UserName = account.Email, Email = account.Email, EmailConfirmed = confirmedAt.HasValue
            };
            var result = await users.CreateAsync(user);
            if (result.Succeeded)
                result = await users.AddLoginAsync(user, new UserLoginInfo(GoogleSignIn.Provider, account.Subject, "Google"));
            if (!result.Succeeded)
            {
                await transaction.RollbackAsync();
                return await GoogleAccountExists(account);
            }
            AddRegistrationRecords(person.Id, account.Partner, now);
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
            await HttpContext.SignOutAsync(GoogleSignIn.External);
            await IssueCookieAsync(user);
            return LocalRedirect(account.Partner ? PartnerController.ApplicationPath : SafeReturnUrl(account.ReturnUrl, OnboardingPath));
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 })
        {
            await transaction.RollbackAsync();
            return await GoogleAccountExists(account);
        }
    }

    [Authorize]
    [HttpGet(GoogleLinkPath)]
    public IActionResult GoogleLink() => google.CanStart(Request)
        ? View("~/Views/Auth/GoogleLink.cshtml") : LocalRedirect(ProfilePath);

    [Authorize]
    [HttpPost(GoogleLinkPath)]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> GoogleLink(string? password)
    {
        var user = await CurrentIdentity();
        var session = User.FindFirstValue(JwtRegisteredClaimNames.Jti);
        if (!google.CanStart(Request) || session is null || user is null || !await CanUseExternalSignIn(user))
            return await GoogleUnavailable();
        if (!await CheckLinkPassword(user, password))
            return View("~/Views/Auth/GoogleLink.cshtml");
        if (!(await users.ResetAccessFailedCountAsync(user)).Succeeded) return await GoogleUnavailable();
        await HttpContext.SignOutAsync(GoogleSignIn.External);
        return GoogleChallenge(false, "", session);
    }

    [Authorize]
    [HttpPost("/account/google/link/confirm")]
    public async Task<IActionResult> GoogleLinkConfirm()
    {
        var account = await ReadGoogleAccount();
        var user = account is null ? null : await LinkOwner(account);
        if (account is null || user is null) return await GoogleUnavailable();

        var error = await SaveGoogleLink(account, user);
        if (error is not null) return await LinkFailed(error);

        await HttpContext.SignOutAsync(GoogleSignIn.External);
        TempData["GoogleNotice"] = "Google sign-in is connected.";
        return LocalRedirect(ProfilePath);
    }

    private async Task<bool> CheckLinkPassword(ApplicationUser user, string? password)
    {
        if (!string.IsNullOrEmpty(password) && password.Length <= 128)
        {
            if (await users.CheckPasswordAsync(user, password)) return true;
            await users.AccessFailedAsync(user);
        }
        ModelState.AddModelError("password", "Your password could not be confirmed. Try again.");
        return false;
    }

    private async Task<string?> SaveGoogleLink(GoogleAccount account, ApplicationUser user)
    {
        if (!string.Equals(user.NormalizedEmail, users.NormalizeEmail(account.Email), StringComparison.Ordinal))
            return "Choose the Google account that uses your DeepSprout email address.";

        await using var transaction = await db.Database.BeginTransactionAsync();
        var person = await db.Person.FromSqlInterpolated(
            $"SELECT * FROM [iam].[Person] WITH (UPDLOCK) WHERE [Id] = {user.PersonId}").SingleOrDefaultAsync();
        if (person?.Status != "Active" || person.NormalizedEmail != user.NormalizedEmail)
            return "This DeepSprout account is temporarily unavailable.";
        var linked = await users.FindByLoginAsync(GoogleSignIn.Provider, account.Subject);
        if (linked is not null && linked.Id != user.Id)
            return "That Google account is already connected to another account.";
        var logins = await users.GetLoginsAsync(user);
        if (logins.Any(login => login.LoginProvider == GoogleSignIn.Provider && login.ProviderKey != account.Subject))
            return "Your DeepSprout account already has a Google sign-in connected.";

        try
        {
            if (linked is null)
            {
                // AddLoginAsync persists the Identity record and the provider mapping together.
                if (account.GoogleControlsEmail && !user.EmailConfirmed)
                {
                    user.EmailConfirmed = true;
                    person.EmailVerifiedAtUtc = DateTime.UtcNow;
                }
                if (!(await users.AddLoginAsync(user, new UserLoginInfo(GoogleSignIn.Provider, account.Subject, "Google"))).Succeeded)
                    return "Google could not be connected. Please try again.";
            }
            await transaction.CommitAsync();
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 })
        {
            return "Google could not be connected because the account changed. Please try again.";
        }

        return null;
    }

    private ChallengeResult GoogleChallenge(bool partner, string returnUrl, string? linkSession = null)
    {
        var properties = new AuthenticationProperties { RedirectUri = GoogleCompletePath };
        properties.Items["partner"] = partner ? "true" : "false";
        properties.Items["returnUrl"] = returnUrl;
        if (linkSession is not null) properties.Items["linkSession"] = linkSession;
        return Challenge(properties, GoogleSignIn.Provider);
    }

    private sealed record GoogleAccount(string Subject, string Email, string Name, bool GoogleControlsEmail,
        bool Partner, string ReturnUrl, string? LinkSession);

    private async Task<GoogleAccount?> ReadGoogleAccount()
    {
        if (!google.CanStart(Request)) return null;
        var ticket = await HttpContext.AuthenticateAsync(GoogleSignIn.External);
        if (!ticket.Succeeded || ticket.Principal is null || ticket.Properties is null) return null;
        var principal = ticket.Principal;
        var subject = principal.FindFirstValue(ClaimTypes.NameIdentifier);
        var email = principal.FindFirstValue(ClaimTypes.Email);
        var verified = bool.TryParse(principal.FindFirstValue(GoogleSignIn.VerifiedEmail), out var yes) && yes;
        if (string.IsNullOrWhiteSpace(subject) || subject.Length > 255 || string.IsNullOrWhiteSpace(email) ||
            email.Length > 256 || !new EmailAddressAttribute().IsValid(email) || !verified) return null;

        // Google vouches for Gmail and managed Workspace addresses. Other addresses still use DeepSprout confirmation.
        var controlsEmail = email.EndsWith("@gmail.com", StringComparison.OrdinalIgnoreCase) ||
            !string.IsNullOrWhiteSpace(principal.FindFirstValue(GoogleSignIn.HostedDomain));
        var name = principal.FindFirstValue(ClaimTypes.Name)?.Trim() ?? "";
        return new GoogleAccount(subject, email, name.Length > 160 ? "" : name, controlsEmail,
            ticket.Properties.GetString("partner") == "true",
            SafeReturnUrl(ticket.Properties.GetString("returnUrl"), ""), ticket.Properties.GetString("linkSession"));
    }

    private async Task<ApplicationUser?> LinkOwner(GoogleAccount account)
    {
        if (account.LinkSession is null || account.LinkSession != User.FindFirstValue(JwtRegisteredClaimNames.Jti)) return null;
        var user = await CurrentIdentity();
        return user is not null && await CanUseExternalSignIn(user) ? user : null;
    }

    private async Task<bool> CanUseExternalSignIn(ApplicationUser user) =>
        !await users.IsLockedOutAsync(user) && await db.Person.AnyAsync(person => person.Id == user.PersonId && person.Status == "Active");

    private async Task<bool> EmailInUse(string email)
    {
        var normalized = users.NormalizeEmail(email);
        return await users.FindByEmailAsync(email) is not null || await db.Person.AnyAsync(person => person.NormalizedEmail == normalized);
    }

    private static string GoogleDestination(GoogleAccount account) =>
        account.Partner && account.ReturnUrl.Length == 0 ? PartnerController.ApplicationPath : account.ReturnUrl;

    private async Task<IActionResult> GoogleAccountExists(GoogleAccount account)
    {
        var user = await users.FindByEmailAsync(account.Email);
        if (user is not null && await CanUseExternalSignIn(user) && await users.HasPasswordAsync(user))
            return GoogleCompletionView(account, "connect");

        await HttpContext.SignOutAsync(GoogleSignIn.External);
        return GoogleCompletionView(account, "existing");
    }

    private async Task<IActionResult> LinkFailed(string message)
    {
        await HttpContext.SignOutAsync(GoogleSignIn.External);
        TempData["GoogleNotice"] = message;
        return LocalRedirect(ProfilePath);
    }

    private ViewResult GoogleCompletionView(GoogleAccount account, string step, GoogleCompletionViewModel? model = null)
    {
        model ??= new GoogleCompletionViewModel { DisplayName = account.Name };
        model.Email = account.Email;
        model.Partner = account.Partner;
        ViewData["GoogleStep"] = step;
        ViewData["GoogleReturnUrl"] = GoogleDestination(account);
        return View("~/Views/Auth/GoogleComplete.cshtml", model);
    }
}
