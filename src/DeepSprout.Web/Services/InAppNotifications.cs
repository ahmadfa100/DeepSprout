using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static class InAppNotifications
{
    internal const string Application = "institution.InitiativeApplication";
    internal const string Recipient = "task.AssignmentRecipient";
    internal const string InstitutionVerification = "org.VerificationCase";
    internal const string Appointment = "org.StaffAppointment";
    internal const string Excuse = "session.AbsenceExcuse";
    internal const string AttendanceRecord = "session.Attendance";
    private const string Explore = "/member/explore";
    private const string Workspaces = "/workspaces?partner=live#/";

    internal static void Add(DeepSproutV5DbContext db, long person, string resource, long id, string template, DateTime now,
        Guid? eventId = null, string? status = null, string? reason = null) => db.Add(new Notification
    {
        RecipientPersonId = person, EventPublicId = eventId ?? Guid.NewGuid(), TemplateCode = template,
        ResourceKind = resource, ResourceId = id, Status = "Ready", CreatedAtUtc = now,
        ParamsJson = reason is not null ? JsonSerializer.Serialize(new { status, reason }) :
            status is null ? null : JsonSerializer.Serialize(new { status })
    });

    internal sealed record Message(string Title, string Text, string Context);
    internal static Message Describe(Notification row) => (row.ResourceKind, row.TemplateCode) switch
    {
        (InstitutionVerification, "institution.verification.decision") => new("Institution application decision", InstitutionDecisionText(row.ParamsJson), "Institution"),
        (Application, "initiative.application.decision") => new("Initiative application decision", ApplicationText(row.ParamsJson), "Initiative"),
        (Application, "initiative.publication.suspended") => new("Initiative suspended", "The Initiative associated with your application was suspended.", "Initiative"),
        (Application, "initiative.publication.restored") => new("Initiative restored", "Publication was restored for the Initiative associated with your application.", "Initiative"),
        (InitiativeSessions.SessionResource, "SessionRescheduled") => new("Session rescheduled", "A session you registered for has updated details.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionDetailsChanged") => new("Session details updated", "Check the current meeting link or arrival details before attending.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionCancelled") => new("Session cancelled", "A session you registered for was cancelled.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionConfirmed") => new("Session registration confirmed", "Your session registration is confirmed.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionConfirmedLinkAvailable") => new("Session registration confirmed", "Your session registration is confirmed and the meeting link is available in DeepSprout.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionDayLinkAvailable") => new("Session starts in 24 hours", "Your session is tomorrow. The meeting link is available in DeepSprout.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionLinkAvailable") => new("Meeting link available", "Open the session in DeepSprout to view your meeting link.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionDayReminder") => new("Session starts in 24 hours", "Check the current schedule in DeepSprout.", "Initiative session"),
        (InitiativeSessions.SessionResource, "SessionSoonReminder") => new("Session starts soon", "Check the session for your joining or arrival details.", "Initiative session"),
        (SessionTeam.Resource, "SessionHostAssigned") => new("You're hosting a session", "Open your schedule to see the session details.", "Staff workspace"),
        (SessionTeam.Resource, "SessionHostRemoved") => new("Session host changed", "You are no longer assigned to host this session.", "Staff workspace"),
        (SessionTeam.Resource, "SessionHostRescheduled") => new("Session details changed", "Check your schedule for the updated session details.", "Staff workspace"),
        (SessionTeam.Resource, "SessionHostCancelled") => new("Hosted session cancelled", "The session you were scheduled to host was cancelled.", "Staff workspace"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.Confirmed") => new("Outdoor booking confirmed", "Your place was confirmed.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.Cancelled") => new("Outdoor booking cancelled", "Your booking was cancelled.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.Queued") => new("Outdoor waiting list", "You joined the waiting list.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.Offered") => new("Outdoor seat offered", "A place was offered. Check your booking for its current status and deadline.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.OfferExpired") => new("Outdoor seat offer expired", "The hold on your offered place ended.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.OfferDeclined") => new("Outdoor seat offer declined", "Your offered place was declined.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.Rejected") => new("Outdoor booking decision", "Your booking request was declined.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.Pending") => new("Outdoor booking request", "Your booking request is pending.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.ActivitySuspended") => new("Outdoor Activity suspended", "Publication was suspended for the activity associated with your booking.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.ActivityRestored") => new("Outdoor Activity restored", "Publication was restored for the activity associated with your booking.", "Outdoor Activity"),
        (OutdoorActivityBookings.BookingKind, "OutdoorActivity.ActivityRevised") => new("Outdoor Activity updated", "Check your booking for schedule and activity updates.", "Outdoor Activity"),
        (Recipient, "AssignmentReviewed") => new("Assignment reviewed", "Your Coach reviewed a submission.", "Student workspace"),
        (Recipient, "AssignmentPublished") => new("New assignment", "Your Coach assigned new work to you.", "Student workspace"),
        (Recipient, "AssignmentDueSoon") => new("Assignment due soon", "Check your assignment deadline and submission options.", "Student workspace"),
        (Recipient, "AssignmentRevisionRequested") => new("Assignment revision requested", "Your Coach requested changes to your work. See their feedback in DeepSprout.", "Student workspace"),
        (Recipient, "PhysicalReceiptConfirmed") => new("Physical submission received", "Your Coach confirmed they received your work.", "Student workspace"),
        (Appointment, "AppointmentAccepted") => new("Staff appointment accepted", "Your staff appointment was activated.", "Staff workspace"),
        (Appointment, "AppointmentRevoked") => new("Staff appointment revoked", "The Institution ended this staff appointment.", "Staff workspace"),
        (Excuse, "ExcuseRecommended") => new("Excuse recommendation recorded", "A Supervisor has reviewed your absence excuse for an Institution decision.", "Initiative session"),
        (Excuse, "ExcuseDecided") => new("Excuse decision recorded", "The Institution made a decision on your absence excuse.", "Initiative session"),
        (AttendanceRecord, "AttendanceRecorded") => new("Attendance recorded", "A Supervisor recorded your session attendance.", "Attendance"),
        (AttendanceRecord, "AttendanceCorrected") => new("Attendance updated", "A Supervisor updated your session attendance.", "Attendance"),
        (AzmReminderWorker.Resource, _) when row.TemplateCode.StartsWith("Azm.", StringComparison.Ordinal) => AzmMessage(row.ParamsJson),
        _ => new("DeepSprout update", "This update has no available details.", "DeepSprout")
    };

    // Azm notifications carry their own short title and text, written by AzmReminderWorker from saved records.
    private static Message AzmMessage(string? parameters)
    {
        var title = "From Azm";
        var text = "A reminder you set up with Azm.";
        if (parameters is not null)
        {
            using var json = JsonDocument.Parse(parameters);
            if (json.RootElement.TryGetProperty("title", out var value) && value.ValueKind == JsonValueKind.String) title = value.GetString()!;
            if (json.RootElement.TryGetProperty("text", out value) && value.ValueKind == JsonValueKind.String) text = value.GetString()!;
        }
        return new(title, text, "Azm");
    }

    // Only links to DeepSprout's own member pages are allowed.
    private static string AzmLink(Notification notice)
    {
        var fallback = notice.TemplateCode == AzmReminderWorker.SummaryTemplate ? "/member/insights" : "/";
        if (notice.ParamsJson is null) return fallback;
        using var json = JsonDocument.Parse(notice.ParamsJson);
        return json.RootElement.TryGetProperty("link", out var link) && link.ValueKind == JsonValueKind.String &&
            link.GetString() is { } value &&
            (value.StartsWith("/member/", StringComparison.Ordinal) || value.StartsWith("/src/pages/member/", StringComparison.Ordinal)) &&
            !value.Contains("//")
            ? value : fallback;
    }

    private static string InstitutionDecisionText(string? parameters)
    {
        if (parameters is null) return "A decision is available in your Institution application history.";
        using var json = JsonDocument.Parse(parameters);
        var value = json.RootElement;
        if (value.ValueKind == JsonValueKind.Object && value.TryGetProperty("status", out var status) &&
            status.ValueKind == JsonValueKind.String)
        {
            if (status.GetString() == "Approved") return "Your Institution was approved. The Representative workspace is ready.";
            if (status.GetString() == "Rejected")
                return value.TryGetProperty("reason", out var reason) && reason.ValueKind == JsonValueKind.String
                    ? $"Your Institution application was declined. {reason.GetString()}"
                    : "Your Institution application was declined.";
        }
        return "A decision is available in your Institution application history.";
    }

    private static string ApplicationText(string? parameters)
    {
        if (parameters != null)
        {
            using var json = JsonDocument.Parse(parameters);
            if (json.RootElement.ValueKind == JsonValueKind.Object && json.RootElement.TryGetProperty("status", out var status) &&
                status.ValueKind == JsonValueKind.String)
                return status.GetString() switch
                {
                    "Accepted" => "Your application was accepted.", "Queued" => "Your application moved to the waiting list.",
                    "Rejected" => "Your application was declined.", "Suspended" => "Your Initiative participation was suspended.",
                    "Removed" => "Your Initiative participation ended.", "Blocked" => "This Initiative restricted your application access.",
                    "Offered" => "A student seat is available for you. Accept or decline it before the offer expires.",
                    "OfferExpired" => "Your seat offer expired.", "Completed" => "The Initiative is complete. Your participation history is kept.",
                    "OfferDeclined" => "You declined the seat offer.", "Withdrawn" => "You withdrew your Initiative application.",
                    "Cancelled" => "The Initiative was cancelled. Your participation history is kept.",
                    "BlockLifted" => "The Initiative lifted its restriction. You can apply again.",
                    _ => "Your application status changed."
                };
        }
        return "Your application status changed.";
    }

    internal static async Task<string?> Link(DeepSproutV5DbContext db, Notification notice, long person, bool individual,
        DateTime now, CancellationToken ct)
    {
        if (notice.ResourceKind == AzmReminderWorker.Resource && notice.RecipientPersonId == person) return AzmLink(notice);
        if (notice.ResourceId is not long id || Describe(notice).Context == "DeepSprout" || notice.TemplateCode == "AppointmentRevoked") return null;
        var initiatives = from row in db.Set<Initiative>().AsNoTracking()
                          join org in db.Set<Organization>() on row.InstitutionId equals org.Id
                          where org.Kind == "Institution" && org.Status == "Verified" &&
                              (row.Status == "Published" || row.Status == "RegistrationClosed" || row.Status == "Completed")
                          select row;
        var eligible = InitiativeStaffAccess.EligibleInitiatives(db, now);
        var apps = from row in db.Set<InitiativeApplication>().AsNoTracking()
                   join initiative in initiatives on row.InitiativeId equals initiative.Id
                   where row.PersonId == person
                   select new { row, initiative };
        var accepted = apps.Where(item => item.row.Status == "Accepted" && eligible.Any(row => row.Id == item.initiative.Id));
        var activities = from row in db.Set<Experience>().AsNoTracking()
                         join org in db.Set<Organization>() on row.OrganizationId equals org.Id
                         where org.Kind == "Institution" && org.Status == "Verified" &&
                             (row.Status == "Published" || row.Status == "Completed" || row.Status == "Cancelled")
                         select row;
        var bookings = from row in db.Set<ExperienceBooking>().AsNoTracking()
                       join activity in activities on row.ExperienceId equals activity.Id
                       where row.PersonId == person
                       select row;
        var sessions = InitiativeSessions.Rows(db).AsNoTracking().Where(row => row.Status != "Draft");

        switch (notice.ResourceKind)
        {
            case SessionTeam.Resource:
                if (notice.TemplateCode == "SessionHostRemoved") return null;
                var hosting = await InitiativeSessions.Read(db).SingleOrDefaultAsync(row => row.Session.Id == id &&
                    row.Session.Status != "Draft", ct);
                if (hosting is not null)
                    return await SessionTeam.Link(db, hosting.Session, person, hosting.Institution.Id,
                        hosting.Initiative.PublicId, hosting.Institution.PublicId, now, ct);
                var hostedActivity = await (from scheduled in db.Session.AsNoTracking()
                    join activity in activities on scheduled.ExperienceId equals (long?)activity.Id
                    join organization in db.Organization on activity.OrganizationId equals organization.Id
                    where scheduled.Id == id && scheduled.InitiativeId == null
                    select new { scheduled, activity, organization.PublicId }).SingleOrDefaultAsync(ct);
                return hostedActivity is null ? null : await SessionTeam.OutdoorLink(db, hostedActivity.scheduled, person,
                    hostedActivity.activity, hostedActivity.PublicId, now, ct);
            case InstitutionVerification:
                var caseId = await db.VerificationCase.Where(row => row.Id == id && row.Kind == "Institution" &&
                    row.ApplicantPersonId == person).Select(row => (Guid?)row.PublicId).SingleOrDefaultAsync(ct);
                return caseId is Guid applicationCase ? $"{Workspaces}auth/application-status/{applicationCase}" : null;
            case Application:
                if (individual && await apps.Where(item => item.row.Id == id).Select(item => (Guid?)item.row.PublicId).SingleOrDefaultAsync(ct) is { } application)
                    return $"{Explore}?application={application}#my-initiatives";
                var acceptedInitiative = await accepted.Where(item => item.row.Id == id).Select(item => (Guid?)item.initiative.PublicId).SingleOrDefaultAsync(ct);
                return acceptedInitiative is { } student ? $"{Workspaces}student/dashboard?initiative={student}" : null;
            case InitiativeSessions.SessionResource:
            case Excuse:
            case AttendanceRecord:
                var facts = db.Set<Attendance>().AsNoTracking().Where(row => row.PersonId == person);
                if (notice.ResourceKind == Excuse)
                    facts = facts.Where(row => db.Set<AbsenceExcuse>().Any(excuse => excuse.Id == id && excuse.AttendanceId == row.Id && excuse.PersonId == person));
                else if (notice.ResourceKind == AttendanceRecord)
                    facts = facts.Where(row => row.Id == id);
                if (individual && notice.ResourceKind == AttendanceRecord && await (from fact in facts
                        join booking in bookings on fact.BookingId equals (long?)booking.Id
                        join session in db.Set<Session>() on fact.SessionId equals session.Id
                        where fact.RegistrationId == null && session.ExperienceId == booking.ExperienceId
                        select (Guid?)booking.PublicId).SingleOrDefaultAsync(ct) is { } outdoor)
                    return $"{Explore}?booking={outdoor}#my-bookings";
                var registered = await (from registration in db.Set<SessionRegistration>().AsNoTracking()
                                        join session in sessions on registration.SessionId equals session.Id
                                        join initiative in initiatives on session.InitiativeId equals (long?)initiative.Id
                                        where registration.PersonId == person &&
                                            (notice.ResourceKind == InitiativeSessions.SessionResource ? session.Id == id :
                                                facts.Any(row => row.RegistrationId == registration.Id && row.SessionId == session.Id && row.BookingId == null))
                                        select new { session.PublicId, initiativeId = initiative.PublicId,
                                            active = accepted.Any(item => item.initiative.Id == initiative.Id) }).FirstOrDefaultAsync(ct);
                if (registered is null) return null;
                if (individual) return $"{Explore}?session={registered.PublicId}#my-registrations";
                return registered.active ? $"{Workspaces}student/sessions/{registered.PublicId}?initiative={registered.initiativeId}" : null;
            case OutdoorActivityBookings.BookingKind:
                return individual && await bookings.Where(row => row.Id == id).Select(row => (Guid?)row.PublicId).SingleOrDefaultAsync(ct) is { } bookingId
                    ? $"{Explore}?booking={bookingId}#my-bookings" : null;
            case Recipient:
                var assignment = await (from recipient in db.Set<AssignmentRecipient>().AsNoTracking()
                                        join task in db.Set<Assignment>() on recipient.AssignmentId equals task.Id
                                        join team in db.Set<OperationalGroup>() on task.GroupId equals team.Id
                                        join placement in db.Set<GroupMembership>() on team.Id equals placement.GroupId
                                        join item in accepted on placement.ApplicationId equals (long?)item.row.Id
                                        where recipient.Id == id && recipient.PersonId == person && placement.PersonId == person &&
                                            placement.Status == "Active" && placement.EndedAtUtc == null && team.InitiativeId == item.initiative.Id &&
                                            team.ProgramId == null && team.Status != "Archived" && task.Status == "Published"
                                        select new { task.PublicId, initiativeId = item.initiative.PublicId }).FirstOrDefaultAsync(ct);
                return assignment == null ? null : $"{Workspaces}student/tasks/{assignment.PublicId}?initiative={assignment.initiativeId}";
            case Appointment:
                var appointment = await db.Set<StaffAppointment>().AsNoTracking().SingleOrDefaultAsync(row => row.Id == id && row.PersonId == person, ct);
                if (appointment?.InitiativeId is long initiativeId && (appointment.Role is "Coach" or "Supervisor") &&
                    await InitiativeStaffAccess.Active(db, person, appointment.Role, now).AnyAsync(row => row.Id == id, ct) &&
                    await eligible.Where(row => row.Id == initiativeId).Select(row => (Guid?)row.PublicId).SingleOrDefaultAsync(ct) is { } initiativePublicId)
                {
                    var area = appointment.Role == "Coach" ? "mentor" : "supervisor";
                    return $"{Workspaces}{area}/dashboard?initiative={initiativePublicId}";
                }
                if (appointment?.ExperienceId is long activityId &&
                    await OutdoorActivitySchedule.Supervisors(db, activityId, now).AnyAsync(row => row.Id == id && row.PersonId == person, ct) &&
                    await activities.Where(row => row.Id == activityId).Select(row => (Guid?)row.PublicId).SingleOrDefaultAsync(ct) is { } activityPublicId)
                    return $"{Workspaces}supervisor/experiences?activity={activityPublicId}";
                return null;
            default:
                return null;
        }
    }
}
