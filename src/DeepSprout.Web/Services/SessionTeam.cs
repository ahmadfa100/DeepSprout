using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static class SessionTeam
{
    internal const string Resource = "session.SessionHost";
    internal sealed record Option(string Key, string Name, string Role, string? Scope = null);
    internal sealed record Host(long? Person, long? Appointment);

    internal static IQueryable<StaffAppointment> EligibleStaff(DeepSproutV5DbContext db, long? initiative, long? activity, DateTime now) =>
        db.StaffAppointment.Where(row => row.InitiativeId == initiative && row.ExperienceId == activity &&
            (row.Role == "Coach" || row.Role == "Supervisor") && row.Status == "Active" &&
            row.AcceptedAtUtc <= now && row.EndedAtUtc == null &&
            db.Person.Any(person => person.Id == row.PersonId && person.Status == "Active"));

    internal static IQueryable<InitiativeSessions.SessionRow> Assigned(DeepSproutV5DbContext db, long person, string role, DateTime now) =>
        InitiativeSessions.Read(db).Where(row => row.Session.HostPersonId == person && row.Session.Status != "Draft" &&
            InitiativeStaffAccess.Active(db, person, role, now).Any(staff => staff.Id == row.Session.HostStaffAppointmentId));

    internal static async Task<Option[]> Options(DeepSproutV5DbContext db, long? initiative, long actor, DateTime now,
        CancellationToken ct, long? activity = null)
    {
        var staff = await (from appointment in EligibleStaff(db, initiative, activity, now)
                           join person in db.Person on appointment.PersonId equals (long?)person.Id
                           orderby person.DisplayName
                           select new { appointment.PublicId, appointment.Role, person.DisplayName, appointment.Id }).ToListAsync(ct);
        var groups = initiative is null ? [] : await db.OperationalGroup.AsNoTracking().Where(row => row.InitiativeId == initiative &&
            row.Status != "Archived" && row.CoachStaffAppointmentId != null)
            .Select(row => new { row.CoachStaffAppointmentId, row.Name }).ToListAsync(ct);
        var self = await db.Person.Where(row => row.Id == actor).Select(row => row.DisplayName).SingleAsync(ct);
        return [..staff.Select(row => new Option(row.PublicId.ToString(), row.DisplayName, row.Role,
            row.Role == "Coach" ? string.Join(", ", groups.Where(group => group.CoachStaffAppointmentId == row.Id).Select(group => group.Name)) : null)),
            new("self", self, "Representative")];
    }

    internal static async Task<Host?> Resolve(DeepSproutV5DbContext db, Session session, string? selection,
        long actor, DateTime now, CancellationToken ct)
    {
        if (selection == null) return new(session.HostPersonId, session.HostStaffAppointmentId);
        if (selection.Length == 0) return new(null, null);
        if (selection == "self") return new(actor, null);
        if (!Guid.TryParse(selection, out var id)) return null;
        return await EligibleStaff(db, session.InitiativeId, session.ExperienceId, now)
            .Where(row => row.PublicId == id).Select(row => new Host(row.PersonId, row.Id)).SingleOrDefaultAsync(ct);
    }

    internal static async Task<bool> Available(DeepSproutV5DbContext db, Session session, long institution, DateTime now, CancellationToken ct)
    {
        if (session.HostPersonId is not long person) return false;
        return session.HostStaffAppointmentId is long appointment
            ? await EligibleStaff(db, session.InitiativeId, session.ExperienceId, now)
                .AnyAsync(row => row.Id == appointment && row.PersonId == person, ct)
            : await InstitutionAccess.VerifiedInstitutions(db, person).AnyAsync(row => row.Id == institution, ct);
    }

    internal static async Task<StaffAppointment[]?> Supervisors(DeepSproutV5DbContext db, Session session,
        Guid[]? selected, DateTime now, CancellationToken ct)
    {
        if (selected is null) return [];
        var staff = await EligibleStaff(db, session.InitiativeId, session.ExperienceId, now)
            .Where(row => row.Role == "Supervisor" && selected.Contains(row.PublicId)).ToArrayAsync(ct);
        return staff.Length == selected.Distinct().Count() ? staff : null;
    }

    // One person cannot host, supervise or attend two live sessions at the same time, across Initiatives
    // and Outdoor Activities. Returns the title of the clashing session, or null when the person is free.
    internal static async Task<string?> ScheduleConflict(DeepSproutV5DbContext db, long person, Session session, CancellationToken ct)
    {
        return await db.Session.AsNoTracking().Where(other => other.Id != session.Id &&
                (other.Status == "Published" || other.Status == "Completed") &&
                other.StartsAtUtc < session.EndsAtUtc && session.StartsAtUtc < other.EndsAtUtc &&
                (other.HostPersonId == person ||
                 db.SessionDuty.Any(duty => duty.SessionId == other.Id && duty.Status == "Active" && duty.RevokedAtUtc == null &&
                    db.StaffAppointment.Any(staff => staff.Id == duty.StaffAppointmentId && staff.PersonId == person)) ||
                 db.SessionRegistration.Any(registration => registration.SessionId == other.Id && registration.PersonId == person &&
                    (registration.Status == "Pending" || registration.Status == "Confirmed")) ||
                 other.ExperienceId != null && db.ExperienceBooking.Any(booking => booking.ExperienceId == other.ExperienceId &&
                    booking.PersonId == person && booking.Status == "Confirmed")))
            .OrderBy(other => other.StartsAtUtc).Select(other => other.Title).FirstOrDefaultAsync(ct);
    }

    internal static async Task<string?> TeamConflict(DeepSproutV5DbContext db, Session session, long? host,
        IEnumerable<StaffAppointment> supervisors, CancellationToken ct)
    {
        foreach (var person in supervisors.Select(row => row.PersonId).Append(host).OfType<long>().Distinct())
            if (await ScheduleConflict(db, person, session, ct) is { } title)
            {
                var name = await db.Person.Where(row => row.Id == person).Select(row => row.DisplayName).SingleAsync(ct);
                return $"{name} is already scheduled for “{title}” at this time.";
            }
        return null;
    }

    internal static IQueryable<SessionDuty> Duties(DeepSproutV5DbContext db, long session) =>
        db.SessionDuty.Where(row => row.SessionId == session && row.Status == "Active" && row.RevokedAtUtc == null);

    internal static Task<Guid[]> SelectedSupervisors(DeepSproutV5DbContext db, long session, CancellationToken ct) =>
        (from duty in Duties(db, session)
         join appointment in db.StaffAppointment on duty.StaffAppointmentId equals appointment.Id
         select appointment.PublicId).ToArrayAsync(ct);

    internal static async Task SetSupervisors(DeepSproutV5DbContext db, Session session,
        StaffAppointment[] selected, long actor, DateTime now, CancellationToken ct)
    {
        var active = await Duties(db, session.Id).Select(row => row.StaffAppointmentId).ToListAsync(ct);
        var remove = active.Except(selected.Select(row => row.Id)).ToArray();
        foreach (var appointment in await db.StaffAppointment.Where(row => remove.Contains(row.Id)).ToListAsync(ct))
            await AttendanceQrService.SetDuty(db, session, appointment, actor, false, now, ct);
        foreach (var appointment in selected.Where(row => !active.Contains(row.Id)))
            await AttendanceQrService.SetDuty(db, session, appointment, actor, true, now, ct);
    }

    internal static async Task<string?> Selection(DeepSproutV5DbContext db, Session row, long actor, CancellationToken ct) =>
        row.HostStaffAppointmentId is long host
            ? await db.StaffAppointment.Where(item => item.Id == host).Select(item => item.PublicId.ToString()).SingleAsync(ct)
            : row.HostPersonId == actor ? "self" : null;

    internal static async Task RecordChange(DeepSproutV5DbContext db, Session session, long? previous, long? previousAppointment,
        long actor, DateTime now, bool notify, CancellationToken ct)
    {
        var current = session.HostPersonId;
        if (current == previous && session.HostStaffAppointmentId == previousAppointment) return;
        var names = await db.Person.Where(row => row.Id == current || row.Id == previous)
            .ToDictionaryAsync(row => row.Id, row => row.DisplayName, ct);
        var from = previous.HasValue ? names.GetValueOrDefault(previous.Value) : null;
        var to = current.HasValue ? names.GetValueOrDefault(current.Value) : null;
        InitiativeWork.Audit(db, InitiativeSessions.SessionResource, session.Id, actor, "Representative", "SessionHostChanged",
            session.Status, session.Status, to is null ? $"Host removed ({from})" : from is null ? $"Host assigned: {to}" : $"{from} → {to}",
            now, new { previous, current, previousAppointment, session.HostStaffAppointmentId });
        if (!notify) return;
        if (previous.HasValue && previous != current)
            OperationalNotifications.Publish(db, previous.Value, Resource, session.Id, "SessionHostRemoved", now);
        Notify(db, session, "SessionHostAssigned", now);
    }

    internal static void Notify(DeepSproutV5DbContext db, Session session, string template, DateTime now)
    {
        if (session.HostPersonId is long host)
            OperationalNotifications.Publish(db, host, Resource, session.Id, template, now);
    }

    internal static async Task<string?> Link(DeepSproutV5DbContext db, Session session, long person, long institution,
        Guid initiative, Guid organization, DateTime now, CancellationToken ct)
    {
        if (session.HostPersonId != person || !await Available(db, session, institution, now, ct)) return null;
        var workspace = session.HostStaffAppointmentId is long id
            ? await db.StaffAppointment.Where(row => row.Id == id).Select(row => row.Role).SingleAsync(ct) : "Representative";
        var route = workspace switch
        {
            "Coach" => $"mentor/schedule/{session.PublicId}?initiative={initiative}",
            "Supervisor" => $"supervisor/schedule/{session.PublicId}?initiative={initiative}",
            _ => $"organization/sessions/{session.PublicId}?initiative={initiative}&institution={organization}"
        };
        return "/workspaces?partner=live#/" + route;
    }

    internal static async Task<string?> OutdoorLink(DeepSproutV5DbContext db, Session session, long person, Experience activity,
        Guid institution, DateTime now, CancellationToken ct)
    {
        if (session.HostPersonId != person || !await Available(db, session, activity.OrganizationId, now, ct)) return null;
        var route = session.HostStaffAppointmentId == null
            ? $"organization/activities/{activity.PublicId}?tab=attendance&institution={institution}"
            : $"supervisor/experiences?activity={activity.PublicId}";
        return "/workspaces?partner=live#/" + route;
    }
}
