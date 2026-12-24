using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed class PagesController(PageCatalog pages, DeepSproutV5DbContext db, IWebHostEnvironment environment) : Controller
{
    [Authorize]
    [ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
    public Task<IActionResult> ShowProtected(string? page, CancellationToken ct) =>
        User.HasClaim(PersonalRecords.IndividualClaim, "true") ? Show(page, ct) :
            Task.FromResult<IActionResult>(LocalRedirect("/workspaces/student/dashboard"));

    public async Task<IActionResult> Show(string? page, CancellationToken ct)
    {
        if (!HttpMethods.IsGet(Request.Method) && !HttpMethods.IsHead(Request.Method))
        {
            return StatusCode(StatusCodes.Status405MethodNotAllowed);
        }

        if (!pages.TryGetView(page ?? "", out var view))
        {
            return NotFound();
        }

        if (page == "member/dashboard") return LocalRedirect(Url.Content("~/") + Request.QueryString);
        if (page == "partners")
        {
            var query = QueryString.Create(Request.Query.Where(pair =>
                !pair.Key.Equals("partner", StringComparison.OrdinalIgnoreCase))).Add("partner", "true");
            return LocalRedirect(Url.Content("~/register") + query);
        }

        if (page == "not-found")
        {
            Response.StatusCode = StatusCodes.Status404NotFound;
            Response.Headers.CacheControl = "no-store";
        }

        var adminPage = page == "admin";
        var workspacesPage = page == "workspaces";
        if (adminPage || workspacesPage) Response.Headers.CacheControl = "no-store";
        // Workspace pages are /workspaces/{area}/{page}. A signed-in account works on its real records there;
        // ?demo=1 opens the fictional local demo. Guests may open only the partner entry, invitations and the demo.
        var workspacePath = RouteData.Values["path"] as string ?? "";
        var workspaceArea = workspacePath.Split('/')[0].ToLowerInvariant();
        var demoWorkspace = Request.Query["demo"] == "1";
        var guestWorkspacePage = workspaceArea is "" or "join" or "participant" ||
            workspaceArea == "auth" && !workspacePath.StartsWith("auth/staff-access", StringComparison.OrdinalIgnoreCase) &&
            !workspacePath.StartsWith("auth/application-status", StringComparison.OrdinalIgnoreCase);
        if (workspacesPage && User.Identity?.IsAuthenticated != true &&
            (!demoWorkspace && !guestWorkspacePage ||
             // Links from before the clean addresses: /workspaces?partner=live#/...
             workspacePath == "" && Request.Query["partner"] == "live" && Request.Query["staffInvite"] != "1"))
            return Challenge();
        if (adminPage)
        {
            if (User.Identity?.IsAuthenticated != true) return Challenge();
            if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
            if (!environment.IsDevelopment() || Request.Query["demo"] != "1" && Request.Query["legacy"] != "1")
                return LocalRedirect("/workspaces/admin/overview");
        }
        var liveAdminWorkspace = workspacesPage && (workspaceArea == "admin" ||
            workspacePath == "" && Request.Query["community"] == "live");
        if (liveAdminWorkspace)
        {
            if (User.Identity?.IsAuthenticated != true) return Challenge();
            if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        }
        if (workspacesPage && User.Identity?.IsAuthenticated == true &&
            await PersonalRecords.PersonId(db, User, ct) is { } personId)
        {
            ViewData["CommunityAdmin"] = await PersonalRecords.PlatformAdmins(db).Where(person => person.Id == personId)
                .Select(person => person.DisplayName).SingleOrDefaultAsync(ct);
            if (!demoWorkspace)
                ViewData["RepresentativeName"] = await db.Set<Person>().Where(person => person.Id == personId)
                    .Select(person => person.DisplayName).SingleOrDefaultAsync(ct);
        }
        var viewPath = $"~/Views/{view}.cshtml";
        return View(viewPath);
    }
}
