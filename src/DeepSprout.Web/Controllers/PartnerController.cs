using System.IdentityModel.Tokens.Jwt;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

// The dedicated Partner (Institution Representative) application page.
// The page itself only checks who is signed in; all application rules stay in InstitutionsController.
public sealed class PartnerController(DeepSproutV5DbContext db, UserManager<ApplicationUser> users) : Controller
{
    internal const string ApplicationPath = "/partner/application";

    [AllowAnonymous]
    [HttpGet(ApplicationPath)]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public async Task<IActionResult> Application()
    {
        // Keep the Partner intent for a visitor who still needs an account.
        if (User.Identity?.IsAuthenticated != true)
            return LocalRedirect("/src/pages/auth/register/register.html?partner=true&returnUrl=" + Uri.EscapeDataString(ApplicationPath));

        var userId = User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value;
        var user = userId is null ? null : await users.FindByIdAsync(userId);
        if (user is null) return Challenge();
        if (!user.EmailConfirmed) return LocalRedirect("/account/verify-email?partner=true");

        var person = await db.Person.AsNoTracking().SingleAsync(row => row.Id == user.PersonId);
        ViewData["ApplicantName"] = person.DisplayName;
        ViewData["Email"] = user.Email;
        ViewData["HasIndividual"] = person.IndividualEnabledAtUtc != null;
        return View("~/Views/Partner/Application.cshtml");
    }
}
