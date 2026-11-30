using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class AdminAccountsController
{
    private const int PageSize = 30;

    [HttpGet]
    public async Task<IActionResult> Directory([FromQuery] string? q, [FromQuery] string? status,
        [FromQuery] int page = 1, CancellationToken ct = default)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        q = q?.Trim();
        if (q?.Length > 320 || page is < 1 or > 10000 || status is not (null or "Active" or "Suspended" or "Closed"))
            return BadRequest("Use a valid account filter and page.");
        var normalizedEmail = q is { Length: > 0 } ? users.NormalizeEmail(q) : null;
        Guid? id = Guid.TryParse(q, out var publicId) ? publicId : null;
        var rows = await (from person in db.Set<Person>().AsNoTracking()
                          join user in db.Set<ApplicationUser>() on person.Id equals user.PersonId
                          where (status == null || person.Status == status) &&
                            (string.IsNullOrEmpty(q) || person.DisplayName.Contains(q) ||
                             user.NormalizedEmail == normalizedEmail || id != null && person.PublicId == id)
                          orderby person.DisplayName, person.Id
                          select new { id = person.PublicId, person.DisplayName, person.Status,
                              isAdmin = person.PlatformRole == "Admin", user.EmailConfirmed })
            .Skip((page - 1) * PageSize).Take(PageSize + 1).ToListAsync(ct);
        return Ok(new { items = rows.Take(PageSize), hasMore = rows.Count > PageSize });
    }

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Account(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var accessHistory = AdminAudit.AccessHistory(db);
        var row = await (from person in db.Set<Person>().AsNoTracking()
                         join user in db.Set<ApplicationUser>() on person.Id equals user.PersonId
                         where person.PublicId == id
                         select new { person.Id, person.DisplayName, person.Status, person.PlatformRole,
                             person.IndividualEnabledAtUtc, user.Email, user.EmailConfirmed,
                             version = accessHistory.Where(item => item.ResourceId == person.Id).Max(item => (long?)item.Id) ?? 0 }).SingleOrDefaultAsync(ct);
        if (row is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var active = row.Status == "Active";
        var grants = new List<WorkspaceGrant>();
        if (row.PlatformRole == "Admin") grants.Add(new WorkspaceGrant("Platform Admin", null, "Granted", active));
        if (row.IndividualEnabledAtUtc != null) grants.Add(new WorkspaceGrant("Individual", null, "Enabled", active));

        var memberships = await (from member in db.Set<OrganizationMember>().AsNoTracking()
                                 join org in db.Set<Organization>() on member.OrganizationId equals org.Id
                                 where member.PersonId == row.Id && org.Kind == "Institution"
                                 orderby org.Name, member.Id
                                 select new { member.Status, member.RevokedAtUtc, org.Name, OrganizationStatus = org.Status }).ToListAsync(ct);
        grants.AddRange(memberships.Select(member => new WorkspaceGrant("Institution Representative", member.Name,
            member.Status, active && row.EmailConfirmed && member.Status == "Active" && member.RevokedAtUtc == null &&
            member.OrganizationStatus == "Verified")));

        var availableInitiatives = InitiativeStaffAccess.EligibleInitiatives(db, now);
        var staff = db.Set<StaffAppointment>().AsNoTracking().Where(item => item.PersonId == row.Id);
        var initiativeStaff = await (from appointment in staff
                                     join initiative in db.Set<Initiative>() on appointment.InitiativeId equals (long?)initiative.Id
                                     join revision in db.Set<InitiativeRevision>() on initiative.CurrentRevisionId equals (long?)revision.Id
                                     where appointment.ExperienceId == null && revision.InitiativeId == initiative.Id &&
                                         (appointment.Role == "Coach" || appointment.Role == "Supervisor")
                                     orderby revision.Title, appointment.Id
                                     select new { appointment, revision.Title,
                                         available = availableInitiatives.Any(item => item.Id == initiative.Id) }).ToListAsync(ct);
        grants.AddRange(initiativeStaff.Select(item => new WorkspaceGrant("Initiative " + item.appointment.Role, item.Title,
            item.appointment.Status, active && item.available && ActiveAppointment(item.appointment, now))));

        var activityStaff = await (from appointment in staff
                                   join activity in db.Set<Experience>() on appointment.ExperienceId equals (long?)activity.Id
                                   join terms in db.Set<ExperienceRevision>() on activity.CurrentRevisionId equals (long?)terms.Id
                                   join org in db.Set<Organization>() on activity.OrganizationId equals org.Id
                                   where appointment.InitiativeId == null && appointment.Role == "Supervisor" &&
                                       terms.ExperienceId == activity.Id && org.Kind == "Institution"
                                   orderby terms.Title, appointment.Id
                                   select new { appointment, terms.Title, available = org.Status == "Verified" &&
                                       (activity.Status == "Published" || activity.Status == "Completed") }).ToListAsync(ct);
        grants.AddRange(activityStaff.Select(item => new WorkspaceGrant("Activity Supervisor", item.Title, item.appointment.Status,
            active && row.EmailConfirmed && item.available && ActiveAppointment(item.appointment, now))));

        var admission = await (from item in db.Set<InitiativeApplication>().AsNoTracking()
                               join terms in db.Set<InitiativeRevision>() on item.TermsRevisionId equals terms.Id
                               where item.PersonId == row.Id && terms.InitiativeId == item.InitiativeId &&
                                   (item.Status == "Accepted" || item.Status == "Suspended")
                               select new { item.Status, terms.Title,
                                   available = availableInitiatives.Any(initiative => initiative.Id == item.InitiativeId) }).ToListAsync(ct);
        grants.AddRange(admission.Select(item => new WorkspaceGrant("Student", item.Title, item.Status,
            active && item.Status == "Accepted" && item.available)));

        var history = await AdminAudit.Read(db, accessHistory.Where(item => item.ResourceId == row.Id)).Take(50).ToListAsync(ct);
        var canManage = row.PlatformRole != "Admin";
        return Ok(new
        {
            id, row.DisplayName, row.Status, row.Email, row.EmailConfirmed, isAdmin = row.PlatformRole == "Admin",
            canSuspend = canManage && active, canRestore = canManage && row.Status == "Suspended",
            canRevokeSessions = canManage && active, row.version,
            grants, history
        });
    }

    private static bool ActiveAppointment(StaffAppointment appointment, DateTime now) =>
        appointment.Status == "Active" && appointment.AcceptedAtUtc <= now && appointment.EndedAtUtc == null;

    private sealed record WorkspaceGrant(string Role, string? Scope, string Status, bool Effective);
}
