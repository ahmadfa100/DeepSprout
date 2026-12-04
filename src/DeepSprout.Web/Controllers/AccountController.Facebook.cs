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

// Facebook sign-in. The account is found by Facebook's stable app-scoped user id, never by email alone.
// Facebook does not prove email ownership to DeepSprout, so every new address goes through DeepSprout confirmation.
public sealed partial class AccountController
{
    private const string FacebookCompletePath = "/account/facebook/complete";
    private const string FacebookLinkPath = "/account/facebook/link";
    private const string FacebookView = "~/Views/Auth/FacebookComplete.cshtml";

    [HttpPost("/account/facebook/start")]
    [AllowAnonymous]
    public async Task<IActionResult> FacebookStart(bool partner, string? returnUrl)
    {
        if (!facebook.CanStart(Request)) return RedirectToAction(nameof(FacebookUnavailable));
        if (User.Identity?.IsAuthenticated == true) return LocalRedirect(ProfilePath);
        await HttpContext.SignOutAsync(FacebookSignIn.External);
        var destination = SafeReturnUrl(returnUrl, "");
        partner |= destination is EmailVerificationPath or PartnerController.ApplicationPath;
        return FacebookChallenge(partner, destination);
    }

    [HttpGet("/account/facebook/unavailable")]
    [AllowAnonymous]
    public Task<IActionResult> FacebookUnavailable() =>
        FacebookNotice("Facebook sign-in is temporarily unavailable. Try again or use another sign-in method.");

    [HttpGet("/account/facebook/cancelled")]
    [AllowAnonymous]
    public Task<IActionResult> FacebookCancelled() =>
        FacebookNotice("Facebook sign-in was cancelled. Nothing was changed.");

    [HttpGet(FacebookCompletePath)]
    [AllowAnonymous]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> FacebookComplete()
    {
        var account = await ReadFacebookAccount();
        if (account is null) return await FacebookUnavailable();
        if (account.LinkSession is not null)
        {
            if (await FacebookLinkOwner(account) is null) return await FacebookUnavailable();
            return FacebookCompletionView(account, "link");
        }
        if (User.Identity?.IsAuthenticated == true) return await FacebookUnavailable();

        var linked = await users.FindByLoginAsync(FacebookSignIn.Provider, account.Subject);
        if (linked is not null)
        {
            if (!await CanUseExternalSignIn(linked)) return await FacebookUnavailable();
            await HttpContext.SignOutAsync(FacebookSignIn.External);
            return await CompleteSignIn(linked, FacebookDestination(account));
        }
        // A matching email is never merged automatically. The owner must prove the existing account first.
        if (account.Email is not null && await EmailInUse(account.Email))
            return await FacebookAccountExists(account, account.Email);
        return FacebookCompletionView(account, "register");
    }

    [HttpPost(FacebookCompletePath)]
    [AllowAnonymous]
    [RequestSizeLimit(8192)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> FacebookRegister([Bind(nameof(FacebookCompletionViewModel.DisplayName),
        nameof(FacebookCompletionViewModel.Email), nameof(FacebookCompletionViewModel.AcceptTerms))] FacebookCompletionViewModel model)
    {
        var account = await ReadFacebookAccount();
        if (account is null || account.LinkSession is not null || User.Identity?.IsAuthenticated == true)
            return await FacebookUnavailable();
        model.DisplayName = model.DisplayName?.Trim() ?? "";
        model.Email = model.Email?.Trim() ?? "";
        if (model.DisplayName.Length < 2) ModelState.AddModelError(nameof(model.DisplayName), "Enter your full name.");
        if (!ModelState.IsValid) return FacebookCompletionView(account, "register", model);
        if (await users.FindByLoginAsync(FacebookSignIn.Provider, account.Subject) is not null)
            return await FacebookAccountExists(account, model.Email);
        if (await EmailInUse(model.Email))
            return await FacebookAccountExists(account, model.Email);

        var now = DateTime.UtcNow;
        ApplicationUser user;
        await using (var transaction = await db.Database.BeginTransactionAsync())
        {
            try
            {
                var person = NewPerson(model.DisplayName, users.NormalizeEmail(model.Email), account.Partner, now);
                db.Person.Add(person);
                await db.SaveChangesAsync();

                // EmailConfirmed stays false until the DeepSprout confirmation link is used.
                user = new ApplicationUser { PersonId = person.Id, UserName = model.Email, Email = model.Email };
                var result = await users.CreateAsync(user);
                if (result.Succeeded)
                    result = await users.AddLoginAsync(user, new UserLoginInfo(FacebookSignIn.Provider, account.Subject, "Facebook"));
                if (!result.Succeeded)
                {
                    await transaction.RollbackAsync();
                    return await FacebookAccountExists(account, model.Email);
                }
                AddRegistrationRecords(person.Id, account.Partner, now);
                await db.SaveChangesAsync();
                await transaction.CommitAsync();
            }
            catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 })
            {
                await transaction.RollbackAsync();
                return await FacebookAccountExists(account, model.Email);
            }
        }

        await HttpContext.SignOutAsync(FacebookSignIn.External);
        await IssueCookieAsync(user);
        var delivery = await DeliverVerification(user, HttpContext.RequestAborted);
        if (account.Partner)
        {
            TempData["VerificationDelivery"] = delivery;
            return LocalRedirect(PartnerController.ApplicationPath);
        }
        return LocalRedirect(SafeReturnUrl(account.ReturnUrl, OnboardingPath));
    }

    [HttpPost("/account/facebook/connect")]
    [AllowAnonymous]
    [RequestSizeLimit(8192)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> FacebookConnectExisting(string? email, string? password)
    {
        var account = await ReadFacebookAccount();
        if (account is null || account.LinkSession is not null || User.Identity?.IsAuthenticated == true)
            return await FacebookUnavailable();

        var user = string.IsNullOrWhiteSpace(email) || email.Length > 256 ? null : await users.FindByEmailAsync(email.Trim());
        var model = new FacebookCompletionViewModel { Email = email?.Trim() ?? "" };
        if (user is null || !await CanUseExternalSignIn(user) || !await users.HasPasswordAsync(user))
        {
            ModelState.AddModelError("password", "Your password could not be confirmed. Try again.");
            return FacebookCompletionView(account, "connect", model);
        }
        if (!await CheckLinkPassword(user, password))
            return FacebookCompletionView(account, "connect", model);
        if (!(await users.ResetAccessFailedCountAsync(user)).Succeeded)
            return await FacebookUnavailable();

        var error = await SaveFacebookLink(account, user);
        await HttpContext.SignOutAsync(FacebookSignIn.External);
        if (error is not null)
        {
            ViewData["FacebookLinkError"] = error;
            return FacebookCompletionView(account, "existing", model);
        }
        return await CompleteSignIn(user, FacebookDestination(account));
    }

    [Authorize]
    [HttpGet(FacebookLinkPath)]
    public IActionResult FacebookLink() => facebook.CanStart(Request)
        ? View("~/Views/Auth/FacebookLink.cshtml") : LocalRedirect(ProfilePath);

    [Authorize]
    [HttpPost(FacebookLinkPath)]
    [RequestSizeLimit(8192)]
    public async Task<IActionResult> FacebookLink(string? password)
    {
        var user = await CurrentIdentity();
        var session = User.FindFirstValue(JwtRegisteredClaimNames.Jti);
        if (!facebook.CanStart(Request) || session is null || user is null || !await CanUseExternalSignIn(user))
            return await FacebookUnavailable();
        if (!await CheckLinkPassword(user, password))
            return View("~/Views/Auth/FacebookLink.cshtml");
        if (!(await users.ResetAccessFailedCountAsync(user)).Succeeded) return await FacebookUnavailable();
        await HttpContext.SignOutAsync(FacebookSignIn.External);
        // The current session id travels in the protected OAuth state, so only this session can finish the link.
        return FacebookChallenge(false, "", session);
    }

    [Authorize]
    [HttpPost("/account/facebook/link/confirm")]
    public async Task<IActionResult> FacebookLinkConfirm()
    {
        var account = await ReadFacebookAccount();
        var user = account is null ? null : await FacebookLinkOwner(account);
        if (account is null || user is null) return await FacebookUnavailable();

        var error = await SaveFacebookLink(account, user);
        await HttpContext.SignOutAsync(FacebookSignIn.External);
        TempData["FacebookNotice"] = error ?? "Facebook sign-in is connected.";
        return LocalRedirect(ProfilePath);
    }

    private async Task<string?> SaveFacebookLink(FacebookAccount account, ApplicationUser user)
    {
        await using var transaction = await db.Database.BeginTransactionAsync();
        var person = await db.Person.FromSqlInterpolated(
            $"SELECT * FROM [iam].[Person] WITH (UPDLOCK) WHERE [Id] = {user.PersonId}").SingleOrDefaultAsync();
        if (person?.Status != "Active") return "This DeepSprout account is temporarily unavailable.";
        var linked = await users.FindByLoginAsync(FacebookSignIn.Provider, account.Subject);
        if (linked is not null && linked.Id != user.Id)
            return "That Facebook account is already connected to another DeepSprout account.";
        var logins = await users.GetLoginsAsync(user);
        if (logins.Any(login => login.LoginProvider == FacebookSignIn.Provider && login.ProviderKey != account.Subject))
            return "Your DeepSprout account already has a different Facebook sign-in connected.";

        try
        {
            // Linking never changes EmailConfirmed. Only the DeepSprout confirmation link can do that.
            if (linked is null &&
                !(await users.AddLoginAsync(user, new UserLoginInfo(FacebookSignIn.Provider, account.Subject, "Facebook"))).Succeeded)
                return "Facebook could not be connected. Please try again.";
            await transaction.CommitAsync();
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 })
        {
            return "Facebook could not be connected because the account changed. Please try again.";
        }
        return null;
    }

    private ChallengeResult FacebookChallenge(bool partner, string returnUrl, string? linkSession = null)
    {
        var properties = new AuthenticationProperties { RedirectUri = FacebookCompletePath };
        properties.Items["partner"] = partner ? "true" : "false";
        properties.Items["returnUrl"] = returnUrl;
        if (linkSession is not null) properties.Items["linkSession"] = linkSession;
        return Challenge(properties, FacebookSignIn.Provider);
    }

    private sealed record FacebookAccount(string Subject, string? Email, string Name, bool Partner, string ReturnUrl, string? LinkSession);

    private async Task<FacebookAccount?> ReadFacebookAccount()
    {
        if (!facebook.CanStart(Request)) return null;
        var ticket = await HttpContext.AuthenticateAsync(FacebookSignIn.External);
        if (!ticket.Succeeded || ticket.Principal is null || ticket.Properties is null) return null;
        var subject = ticket.Principal.FindFirstValue(ClaimTypes.NameIdentifier);
        if (string.IsNullOrWhiteSpace(subject) || subject.Length > 255) return null;

        // Facebook may omit the email (phone sign-ups, or the person declined). It is only a suggestion.
        var email = ticket.Principal.FindFirstValue(ClaimTypes.Email)?.Trim();
        if (email is not null && (email.Length > 256 || !new EmailAddressAttribute().IsValid(email))) email = null;
        var name = ticket.Principal.FindFirstValue(ClaimTypes.Name)?.Trim() ?? "";
        return new FacebookAccount(subject, email, name.Length > 160 ? "" : name,
            ticket.Properties.GetString("partner") == "true",
            SafeReturnUrl(ticket.Properties.GetString("returnUrl"), ""), ticket.Properties.GetString("linkSession"));
    }

    private async Task<ApplicationUser?> FacebookLinkOwner(FacebookAccount account)
    {
        if (account.LinkSession is null || account.LinkSession != User.FindFirstValue(JwtRegisteredClaimNames.Jti)) return null;
        var user = await CurrentIdentity();
        return user is not null && await CanUseExternalSignIn(user) ? user : null;
    }

    private static string FacebookDestination(FacebookAccount account) =>
        account.Partner && account.ReturnUrl.Length == 0 ? PartnerController.ApplicationPath : account.ReturnUrl;

    private async Task<IActionResult> FacebookAccountExists(FacebookAccount account, string email)
    {
        var user = await users.FindByEmailAsync(email);
        var model = new FacebookCompletionViewModel { Email = email };
        if (user is not null && await CanUseExternalSignIn(user) && await users.HasPasswordAsync(user))
            return FacebookCompletionView(account, "connect", model);

        await HttpContext.SignOutAsync(FacebookSignIn.External);
        return FacebookCompletionView(account, "existing", model);
    }

    private async Task<IActionResult> FacebookNotice(string message)
    {
        await HttpContext.SignOutAsync(FacebookSignIn.External);
        TempData["FacebookNotice"] = message;
        return LocalRedirect(User.Identity?.IsAuthenticated == true ? ProfilePath : LoginPath);
    }

    private ViewResult FacebookCompletionView(FacebookAccount account, string step, FacebookCompletionViewModel? model = null)
    {
        model ??= new FacebookCompletionViewModel { DisplayName = account.Name, Email = account.Email ?? "" };
        model.Partner = account.Partner;
        model.EmailFromFacebook = account.Email is not null &&
            string.Equals(model.Email, account.Email, StringComparison.OrdinalIgnoreCase);
        ViewData["FacebookStep"] = step;
        ViewData["FacebookReturnUrl"] = FacebookDestination(account);
        return View(FacebookView, model);
    }
}
