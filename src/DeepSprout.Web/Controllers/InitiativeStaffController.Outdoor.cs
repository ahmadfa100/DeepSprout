using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class InitiativeStaffController
{
    [HttpGet("outdoor/owned/{activityId:guid}")]
    public async Task<IActionResult> OutdoorOwned(Guid activityId, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var activity = await db.Set<Experience>().AsNoTracking().SingleOrDefaultAsync(row => row.PublicId == activityId &&
            InstitutionAccess.VerifiedInstitutions(db, actor).Any(org => org.Id == row.OrganizationId), ct);
        if (activity is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var rows = await Appointments(new StaffResource(activity.Id, true)).AsNoTracking()
            .OrderByDescending(row => row.Id).ToListAsync(ct);
        var delivery = await StaffInvitationMail.Latest(db, rows.Select(row => row.Id), ct);
        return Ok(new { canInvite = await Eligible(new StaffResource(activity.Id, true), now, ct),
            appointments = rows.Select(row => View(row, now, delivery)) });
    }

    [HttpGet("outdoor/mine")]
    public async Task<IActionResult> OutdoorMine(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var now = PersonalRecords.Now(clock);
        var rows = await (from appointment in db.Set<StaffAppointment>().AsNoTracking()
                         join activity in db.Set<Experience>() on appointment.ExperienceId equals (long?)activity.Id
                         join org in db.Set<Organization>() on activity.OrganizationId equals org.Id
                         join terms in db.Set<ExperienceRevision>() on activity.CurrentRevisionId equals (long?)terms.Id
                         where terms.ExperienceId == activity.Id && appointment.InitiativeId == null && appointment.Role == "Supervisor" &&
                            (appointment.PersonId == actor || appointment.PersonId == null && appointment.Status == "Pending" &&
                                db.Set<ApplicationUser>().Any(user => user.PersonId == actor && user.EmailConfirmed &&
                                    user.NormalizedEmail == appointment.NormalizedEmail))
                         orderby appointment.Id descending
                         select new { appointment, activityId = activity.PublicId, terms.Title, institution = org.Name,
                             eligible = org.Kind == "Institution" && org.Status == "Verified" &&
                                 (activity.Status == "Published" || activity.Status == "Completed") &&
                                 appointment.AcceptedAtUtc <= now && appointment.EndedAtUtc == null &&
                                 db.Set<ApplicationUser>().Any(user => user.PersonId == actor && user.EmailConfirmed) }).ToListAsync(ct);
        return Ok(rows.Select(row => new { row.activityId, row.Title, row.institution, row.appointment.Role,
            status = EffectiveStatus(row.appointment, now), canOpen = row.eligible && row.appointment.Status == "Active",
            revokedReason = row.appointment.Status == "Revoked" ? row.appointment.EndReason : null }));
    }

    private sealed record StaffResource(long Id, bool Outdoor);

    private async Task<StaffResource?> LockStaffResource(Guid id, bool outdoor, long? actor, CancellationToken ct)
    {
        if (!outdoor)
        {
            var initiative = actor is { } representative ? await LockOwned(id, representative, ct) :
                await InitiativeTerms.Lock(db, id).AsNoTracking().SingleOrDefaultAsync(ct);
            return initiative is null ? null : new StaffResource(initiative.Id, false);
        }

        var activity = await bookings.Lock(id).AsNoTracking().SingleOrDefaultAsync(ct);
        if (activity is null || actor is { } owner && !await InstitutionAccess.VerifiedInstitutions(db, owner)
            .AnyAsync(org => org.Id == activity.OrganizationId, ct)) return null;
        return new StaffResource(activity.Id, true);
    }

    private IQueryable<StaffAppointment> Appointments(StaffResource resource) => resource.Outdoor ?
        db.Set<StaffAppointment>().Where(row => row.ExperienceId == resource.Id && row.InitiativeId == null && row.Role == "Supervisor") :
        Appointments(resource.Id);

    private Task<bool> Eligible(StaffResource resource, DateTime now, CancellationToken ct) =>
        !resource.Outdoor ? Eligible(resource.Id, now, ct) : OutdoorActivities(resource.Id).AnyAsync(row =>
            row.Status == "Published" && db.Set<ExperienceRevision>().Any(terms => terms.Id == row.CurrentRevisionId &&
                terms.ExperienceId == row.Id && terms.EndsAtUtc > now), ct);

    private Task<bool> AvailableOutdoor(long activity, CancellationToken ct) =>
        OutdoorActivities(activity).AnyAsync(row => row.Status == "Published" || row.Status == "Completed", ct);

    private IQueryable<Experience> OutdoorActivities(long activity) => db.Set<Experience>().Where(row => row.Id == activity &&
        db.Set<Organization>().Any(org => org.Id == row.OrganizationId && org.Kind == "Institution" && org.Status == "Verified"));

    private Task<Display> OutdoorDisplay(long id, CancellationToken ct) =>
        (from row in db.Set<Experience>().AsNoTracking()
         join org in db.Set<Organization>() on row.OrganizationId equals org.Id
         where row.Id == id
         select new Display { Institution = org.Name, Title = db.Set<ExperienceRevision>()
             .Where(terms => terms.Id == row.CurrentRevisionId && terms.ExperienceId == id)
             .Select(terms => terms.Title).FirstOrDefault() }).SingleAsync(ct);
}
