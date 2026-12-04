using System.IdentityModel.Tokens.Jwt;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Account;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Antiforgery;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace DeepSprout.Web.Controllers;

public sealed partial class AccountController(
    DeepSproutV5DbContext db,
    UserManager<ApplicationUser> users,
    JwtTokenService tokens,
    IAntiforgery antiforgery,
    IWebHostEnvironment environment,
    VerificationEmail verificationEmail,
    GoogleSignIn google,
    FacebookSignIn facebook,
    IMemoryCache cache) : Controller
{
    private const string LoginView = "~/Views/Auth/Login.cshtml";
    private const string RegisterView = "~/Views/Auth/Register.cshtml";
    private const string LoginPath = "/src/pages/auth/login/login.html";
    private const string OnboardingPath = PersonalRecords.OnboardingPath;
    private const string DefaultDestination = PersonalRecords.HomePath;

    [HttpGet]
    [AllowAnonymous]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult Login(string? returnUrl = null)
    {
        if (User.Identity?.IsAuthenticated == true) return LocalRedirect(SafeReturnUrl(returnUrl, DefaultDestination));
        return View(LoginView, new LoginViewModel { ReturnUrl = SafeReturnUrl(returnUrl, "") });
    }

    [HttpPost]
    [AllowAnonymous]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> Login(LoginViewModel model)
    {
        model.ReturnUrl = SafeReturnUrl(model.ReturnUrl, "");
        if (!ModelState.IsValid) return View(LoginView, model);

        var user = await users.FindByEmailAsync(model.Email.Trim());
        if (user is null || await users.IsLockedOutAsync(user))
        {
            ModelState.AddModelError("", "Invalid email or password, or this account is temporarily unavailable.");
            return View(LoginView, model);
        }

        var active = await db.Set<Person>().AnyAsync(person => person.Id == user.PersonId && person.Status == "Active");
        if (!active || !await users.CheckPasswordAsync(user, model.Password))
        {
            if (active) await users.AccessFailedAsync(user);
            ModelState.AddModelError("", "Invalid email or password, or this account is temporarily unavailable.");
            return View(LoginView, model);
        }

        if (!(await users.ResetAccessFailedCountAsync(user)).Succeeded)
        {
            ModelState.AddModelError("", "Sign-in could not be completed. Try again.");
            return View(LoginView, model);
        }
        return await CompleteSignIn(user, model.ReturnUrl);
    }

    private async Task<IActionResult> CompleteSignIn(ApplicationUser user, string returnUrl)
    {
        await IssueCookieAsync(user);
        if (returnUrl.Length > 0) return LocalRedirect(returnUrl);

        if (await PersonalRecords.PlatformAdmins(db).AnyAsync(person => person.Id == user.PersonId))
            return LocalRedirect("/admin.html");

        if (!await db.Set<Person>().AnyAsync(person => person.Id == user.PersonId && person.IndividualEnabledAtUtc != null))
        {
            var institution = await InstitutionAccess.VerifiedInstitutions(db, user.PersonId).Select(row => (Guid?)row.PublicId).FirstOrDefaultAsync();
            if (institution is Guid institutionId)
                return LocalRedirect($"/workspaces.html?partner=live#/organization/dashboard?institution={institutionId}");
            if (await db.InitiativeApplication.AnyAsync(row => row.PersonId == user.PersonId && row.AcceptedAtUtc != null))
                return LocalRedirect("/workspaces.html?partner=live#/student/dashboard");
            if (await db.StaffAppointment.AnyAsync(row => row.PersonId == user.PersonId && row.Status == "Active"))
                return LocalRedirect("/workspaces.html?partner=live#/auth/staff-access");
            return LocalRedirect(PartnerController.ApplicationPath);
        }

        var onboardingPending = await db.Set<IndividualProfile>().AnyAsync(profile => profile.PersonId == user.PersonId
            && (profile.OnboardingStage == "Started" || profile.OnboardingStage == "QuickSetup" || profile.OnboardingStage == "Story"));
        return LocalRedirect(onboardingPending ? OnboardingPath : DefaultDestination);
    }

    [HttpGet]
    [AllowAnonymous]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public IActionResult Register(string? returnUrl = null, bool partner = false)
    {
        if (User.Identity?.IsAuthenticated == true)
            return LocalRedirect(partner ? PartnerController.ApplicationPath : SafeReturnUrl(returnUrl, DefaultDestination));
        return View(RegisterView, new RegisterViewModel { Partner = partner, ReturnUrl = SafeReturnUrl(returnUrl, "") });
    }

    [HttpPost]
    [AllowAnonymous]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> Register(RegisterViewModel model)
    {
        if (User.Identity?.IsAuthenticated == true)
            return LocalRedirect(model.Partner ? PartnerController.ApplicationPath : SafeReturnUrl(model.ReturnUrl, DefaultDestination));
        model.ReturnUrl = SafeReturnUrl(model.ReturnUrl, "");
        model.DisplayName = model.DisplayName?.Trim() ?? "";
        model.Email = model.Email?.Trim() ?? "";
        if (string.IsNullOrWhiteSpace(model.DisplayName))
            ModelState.AddModelError(nameof(model.DisplayName), "Please enter your name.");
        if (!ModelState.IsValid) return View(RegisterView, model);

        var normalizedEmail = users.NormalizeEmail(model.Email);
        if (await users.FindByEmailAsync(model.Email) is not null ||
            await db.Set<Person>().AnyAsync(person => person.NormalizedEmail == normalizedEmail))
        {
            ModelState.AddModelError(nameof(model.Email), "An account already uses this email address.");
            return View(RegisterView, model);
        }

        var now = DateTime.UtcNow;
        await using var transaction = await db.Database.BeginTransactionAsync();
        try
        {
            var person = NewPerson(model.DisplayName, normalizedEmail, model.Partner, now);
            db.Set<Person>().Add(person);
            await db.SaveChangesAsync();

            var user = new ApplicationUser { PersonId = person.Id, UserName = model.Email, Email = model.Email };
            var result = await users.CreateAsync(user, model.Password);
            if (!result.Succeeded)
            {
                foreach (var error in result.Errors)
                    ModelState.AddModelError(error.Code.Contains("Password", StringComparison.OrdinalIgnoreCase)
                        ? nameof(model.Password) : nameof(model.Email), error.Description);
                await transaction.RollbackAsync();
                return View(RegisterView, model);
            }

            AddRegistrationRecords(person.Id, model.Partner, now);
            await db.SaveChangesAsync();
            await transaction.CommitAsync();
            await IssueCookieAsync(user);
            // Both account types receive the same Identity confirmation link. Only Partner intake waits for it.
            var delivery = await DeliverVerification(user, HttpContext.RequestAborted);
            if (model.Partner)
            {
                TempData["VerificationDelivery"] = delivery;
                return LocalRedirect(PartnerController.ApplicationPath);
            }
            return LocalRedirect(SafeReturnUrl(model.ReturnUrl, OnboardingPath));
        }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException sql && sql.Number is 2601 or 2627)
        {
            await transaction.RollbackAsync();
            ModelState.AddModelError(nameof(model.Email), "An account already uses this email address.");
            return View(RegisterView, model);
        }
    }

    private static Person NewPerson(string name, string? normalizedEmail, bool partner, DateTime now) => new()
    {
        DisplayName = name, NormalizedEmail = normalizedEmail, Status = "Active",
        IndividualEnabledAtUtc = partner ? null : now, CreatedAtUtc = now
    };

    private void AddRegistrationRecords(long personId, bool partner, DateTime now)
    {
        if (!partner) db.Set<IndividualProfile>().Add(PersonalRecords.NewProfile(personId, now));
        db.Set<ConsentRecord>().Add(PersonalRecords.AcceptTerms(personId, now));
    }

    [Authorize]
    [HttpGet]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> Profile()
    {
        var userId = User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value;
        var user = userId is null ? null : await users.FindByIdAsync(userId);
        if (user is null) return Challenge();
        var person = await db.Set<Person>().AsNoTracking().SingleAsync(item => item.Id == user.PersonId);
        ViewData["HasStudentParticipation"] = await db.Set<InitiativeApplication>().AnyAsync(row => row.PersonId == person.Id &&
            (row.AcceptedAtUtc != null || row.Status == "Accepted" || row.Status == "Suspended"));
        if (google.CanStart(Request))
        {
            ViewData["GoogleLinked"] = (await users.GetLoginsAsync(user)).Any(login => login.LoginProvider == GoogleSignIn.Provider);
            ViewData["CanLinkGoogle"] = await users.HasPasswordAsync(user) && ViewData["GoogleLinked"] is false;
        }
        if (facebook.CanStart(Request))
        {
            ViewData["FacebookLinked"] = (await users.GetLoginsAsync(user)).Any(login => login.LoginProvider == FacebookSignIn.Provider);
            ViewData["CanLinkFacebook"] = await users.HasPasswordAsync(user) && ViewData["FacebookLinked"] is false;
        }
        ViewData["EmailConfirmed"] = user.EmailConfirmed;
        return View("~/Views/Account/Profile.cshtml", new ProfileViewModel(person.DisplayName, user.Email ?? ""));
    }

    [Authorize]
    [HttpGet]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> Session()
    {
        var userId = User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value;
        var user = userId is null ? null : await users.FindByIdAsync(userId);
        if (user is null) return Unauthorized();
        var person = await db.Set<Person>().AsNoTracking().SingleAsync(item => item.Id == user.PersonId);
        var csrf = antiforgery.GetAndStoreTokens(HttpContext);
        return Json(new { displayName = person.DisplayName, email = user.Email, emailConfirmed = user.EmailConfirmed, requestToken = csrf.RequestToken });
    }

    [Authorize]
    [HttpPost]
    public async Task<IActionResult> Logout()
    {
        var userId = User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value;
        if (userId is not null)
        {
            var user = await users.FindByIdAsync(userId);
            if (user is not null)
            {
                var result = await users.UpdateSecurityStampAsync(user);
                if (!result.Succeeded) return StatusCode(StatusCodes.Status500InternalServerError);
            }
        }
        await HttpContext.SignOutAsync(GoogleSignIn.External);
        await HttpContext.SignOutAsync(FacebookSignIn.External);
        Response.Cookies.Delete(CookieName, new CookieOptions { Path = "/", Secure = !environment.IsDevelopment() });
        return LocalRedirect(LoginPath);
    }

    private async Task IssueCookieAsync(ApplicationUser user)
    {
        var (token, expires) = await tokens.CreateAsync(user);
        Response.Cookies.Append(CookieName, token, new CookieOptions
        {
            HttpOnly = true, Secure = !environment.IsDevelopment(), SameSite = SameSiteMode.Lax,
            Path = "/", Expires = new DateTimeOffset(expires), IsEssential = true
        });
    }

    private string SafeReturnUrl(string? returnUrl, string fallback) =>
        !string.IsNullOrWhiteSpace(returnUrl) && Url.IsLocalUrl(returnUrl) ? returnUrl : fallback;

    private string CookieName => environment.IsDevelopment() ? "DeepSproutAuth" : "__Host-DeepSproutAuth";
}
