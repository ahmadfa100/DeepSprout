using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.OperationalNotifications;

namespace DeepSprout.Web.Services;

internal sealed class WorkflowNotificationWorker(IServiceScopeFactory scopes, VerificationEmail email, TimeProvider clock,
    IDataProtectionProvider protection,
    ILogger<WorkflowNotificationWorker> logger) : BackgroundService
{
    private sealed record Details(string Organizer, string Resource, string? Title, string Schedule, string Link);

    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(15), clock);
        do
        {
            try
            {
                for (var count = 0; count < 30 && await Deliver(stoppingToken); count++) { }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception error)
            {
                logger.LogWarning("Workflow notifications could not be processed: {FailureType}", error.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    private async Task<bool> Deliver(CancellationToken ct)
    {
        await using var scope = scopes.CreateAsyncScope();
        var db = scope.ServiceProvider.GetRequiredService<DeepSproutV5DbContext>();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var now = PersonalRecords.Now(clock);
        // Keep the selected row locked until delivery state is recorded. Other workers skip it.
        var message = await db.Set<OutboxMessage>().FromSqlInterpolated($"""
            SELECT TOP (1) * FROM [ops].[OutboxMessage] WITH (UPDLOCK, READPAST, ROWLOCK)
            WHERE [Status] = 'Pending' AND [Channel] = 'Email' AND [EventType] LIKE 'Workflow.%'
              AND [NextAttemptAtUtc] <= {now}
            ORDER BY [NextAttemptAtUtc], [Id]
            """).AsTracking().ToListAsync(ct);
        if (message.Count == 0) return false;
        var item = message[0];
        if (item.EventType == StaffInvitationMail.EventType)
        {
            await StaffInvitationMail.Send(db, protection, email, item, now, ct);
            if (item.Status != "Pending")
            {
                item.NextAttemptAtUtc = null;
                StaffInvitationMail.ForgetToken(item);
            }
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            return true;
        }
        var payload = InitiativeWork.Read<Delivery>(item.PayloadJson);
        var details = payload is null || payload.Expires <= now ? null : await Resolve(db, payload, now, ct);
        if (details is null)
        {
            item.Status = "DeadLetter";
            item.LastError = "Recipient or scheduled event is no longer eligible";
        }
        else
        {
            var notice = await db.Set<Notification>().SingleOrDefaultAsync(row =>
                row.EventPublicId == item.EventPublicId && row.RecipientPersonId == payload!.Person &&
                row.TemplateCode == payload.Template, ct);
            if (notice is null)
            {
                notice = new Notification { RecipientPersonId = payload!.Person, EventPublicId = item.EventPublicId,
                    ResourceKind = payload.Resource, ResourceId = payload.Id, TemplateCode = payload.Template, Status = "Ready",
                    CreatedAtUtc = now };
                db.Add(notice);
            }
            notice.EmailOutboxMessageId = item.Id;
            var account = await db.Users.AsNoTracking().Where(user => user.PersonId == payload!.Person && user.EmailConfirmed)
                .Select(user => user.Email).SingleOrDefaultAsync(ct);
            var path = email.WorkflowLink(details.Link);
            var copy = InAppNotifications.Describe(notice);
            item.Attempts++;
            var outcome = account == null || path == null ? VerificationEmail.Outcome.Transient : await email.Deliver(account,
                $"DeepSprout · {copy.Title}", $"DeepSprout\n\n{copy.Text}\n\n{details.Organizer}\n{details.Resource}\n" +
                $"{details.Title}\n{details.Schedule}\n\n{path}\n", ct, item.EventPublicId);
            if (outcome == VerificationEmail.Outcome.Sent)
            {
                item.Status = "Delivered";
                item.DeliveredAtUtc = PersonalRecords.Now(clock);
                item.LastError = null;
            }
            else
            {
                item.LastError = account == null ? "No verified email" :
                    path == null || !email.IsConfigured ? "SMTP unavailable" :
                    outcome == VerificationEmail.Outcome.Permanent ? "SMTP permanently refused the address" : "SMTP did not accept the message";
                if (account == null || outcome == VerificationEmail.Outcome.Permanent || item.Attempts >= 8) item.Status = "DeadLetter";
                else item.NextAttemptAtUtc = now.AddMinutes(Math.Min(360, 2 << (item.Attempts - 1)));
            }
        }
        if (item.Status != "Pending") item.NextAttemptAtUtc = null;
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return true;
    }

    private static async Task<Details?> Resolve(DeepSproutV5DbContext db, Delivery work, DateTime now, CancellationToken ct)
    {
        var person = await db.Set<Person>().AsNoTracking().SingleOrDefaultAsync(row => row.Id == work.Person && row.Status == "Active", ct);
        if (person is null) return null;
        var eligible = InitiativeStaffAccess.EligibleInitiatives(db, now);
        if (work.Resource == SessionTeam.Resource)
        {
            var record = await InitiativeSessions.Read(db).SingleOrDefaultAsync(row => row.Session.Id == work.Id, ct);
            if (record is null)
            {
                var outdoorHost = await (from scheduled in db.Session.AsNoTracking()
                    join activity in db.Experience on scheduled.ExperienceId equals (long?)activity.Id
                    join terms in db.ExperienceRevision on activity.CurrentRevisionId equals (long?)terms.Id
                    join org in db.Organization on activity.OrganizationId equals org.Id
                    where scheduled.Id == work.Id && scheduled.InitiativeId == null && org.Status == "Verified"
                    select new { scheduled, activity, terms.Title, org.Name, org.PublicId }).SingleOrDefaultAsync(ct);
                if (outdoorHost is null) return null;
                var outdoorPath = work.Template == "SessionHostRemoved" ? "/account/profile" :
                    await SessionTeam.OutdoorLink(db, outdoorHost.scheduled, work.Person, outdoorHost.activity,
                        outdoorHost.PublicId, now, ct);
                return outdoorPath is null ? null : new(outdoorHost.Name, outdoorHost.Title, outdoorHost.scheduled.Title,
                    Format(outdoorHost.scheduled.StartsAtUtc, outdoorHost.scheduled.TimeZoneId), outdoorPath);
            }
            var session = record.Session;
            var path = work.Template == "SessionHostRemoved" ? "/account/profile" :
                await SessionTeam.Link(db, session, work.Person, record.Institution.Id, record.Initiative.PublicId,
                    record.Institution.PublicId, now, ct);
            if (path is null || session.Status == "Draft" ||
                session.Status == "Cancelled" && work.Template is "SessionHostAssigned" or "SessionHostRescheduled")
                return null;
            return new(record.Institution.Name, record.Terms.Title, session.Title, Format(session.StartsAtUtc, session.TimeZoneId), path);
        }
        if (work.Resource == InitiativeSessions.SessionResource)
        {
            var record = await InitiativeSessions.Read(db).SingleOrDefaultAsync(row => row.Session.Id == work.Id, ct);
            var registration = await db.SessionRegistration.AsNoTracking().Where(row => row.PersonId == work.Person &&
                row.SessionId == work.Id && (work.Registration == null || row.Id == work.Registration))
                .OrderByDescending(row => row.Id).FirstOrDefaultAsync(ct);
            if (record is null || registration is null) return null;
            var session = record.Session;
            if (work.Template == "SessionCancelled" && session.Status != "Cancelled") return null;
            if (work.Template != "SessionCancelled" && (registration.Status != "Confirmed" || session.Status != "Published" ||
                session.EndsAtUtc <= now || !await eligible.AnyAsync(row => row.Id == session.InitiativeId, ct) ||
                !await InitiativeSessions.Admitted(db, work.Person).AnyAsync(row => row.InitiativeId == session.InitiativeId, ct)))
                return null;
            var release = InitiativeSessions.ReleaseAt(session, record.Terms, registration.RegisteredAtUtc);
            if (work.Scheduled && (session.StartsAtUtc != work.Start || release != work.Reveal)) return null;
            if (work.Template.EndsWith("LinkAvailable", StringComparison.Ordinal) &&
                (!InitiativeSessions.CanJoin(session, record.Terms, registration, now) ||
                 InitiativeSessions.MeetingLink(session.ProtectedLinkRef) is null)) return null;
            var link = person.IndividualEnabledAtUtc != null
                ? $"/src/pages/member/explore/explore.html?session={session.PublicId}#my-registrations"
                : $"/workspaces.html?partner=live#/student/sessions/{session.PublicId}?initiative={record.Initiative.PublicId}";
            var place = registration.Mode == "InPerson" ? $" · Face-to-Face · {session.Venue}" : " · Online";
            var guidance = registration.Mode == "Online" && work.Template is "SessionConfirmed" or "SessionRescheduled"
                ? $"\nMeeting link release {Format(release, session.TimeZoneId)}" : "";
            return new(record.Institution.Name, record.Terms.Title, session.Title,
                Format(session.StartsAtUtc, session.TimeZoneId) + place + guidance, link);
        }
        if (work.Resource == InitiativeWork.RecipientResource)
        {
            var row = await (from target in db.Set<AssignmentRecipient>().AsNoTracking()
                             join item in InitiativeWork.Assignments(db) on target.AssignmentId equals item.Task.Id
                             join org in db.Set<Organization>() on item.Initiative.InstitutionId equals org.Id
                             join revision in db.Set<InitiativeRevision>() on item.Initiative.CurrentRevisionId equals (long?)revision.Id
                             where target.Id == work.Id && target.PersonId == work.Person
                             select new { target, item, org.Name, revision.Title, revision.TimeZoneId }).SingleOrDefaultAsync(ct);
            if (row is null || work.Template == "AssignmentPublished" && row.item.Task.Status != "Published" ||
                work.Scheduled && (row.item.Task.Status != "Published" ||
                row.target.AssignedRevisionNo != work.Revision || row.target.Status is not ("Assigned" or "InProgress" or "NeedsRevision") ||
                !await eligible.AnyAsync(initiative => initiative.Id == row.item.Initiative.Id, ct) ||
                !await InitiativeGroupRecords.CurrentStudents(db, row.item.Initiative.Id)
                    .AnyAsync(member => member.PersonId == work.Person && member.GroupId == row.item.Team.Id, ct))) return null;
            return new(row.Name, row.Title, row.item.Task.Title,
                row.item.Task.DueAtUtc is DateTime due ? $"Due {Format(due, row.TimeZoneId)}" : "",
                $"/workspaces.html?partner=live#/student/tasks/{row.item.Task.PublicId}?initiative={row.item.Initiative.PublicId}");
        }
        if (work.Resource != OutdoorActivityBookings.BookingKind) return null;
        var outdoor = await (from booking in db.Set<ExperienceBooking>().AsNoTracking()
                             join activity in db.Set<Experience>() on booking.ExperienceId equals activity.Id
                             join revision in db.Set<ExperienceRevision>() on activity.CurrentRevisionId equals (long?)revision.Id
                             join org in db.Set<Organization>() on activity.OrganizationId equals org.Id
                             where booking.Id == work.Id && booking.PersonId == work.Person
                             select new { booking, org.Name, revision }).SingleOrDefaultAsync(ct);
        if (outdoor is null || work.Template == "OutdoorActivity.Offered" &&
            (outdoor.booking.Status != "Offered" || outdoor.booking.OfferExpiresAtUtc <= now) ||
            work.Template is "OutdoorActivity.Confirmed" or "OutdoorActivity.ActivityRevised" && outdoor.booking.Status != "Confirmed")
            return null;
        return new(outdoor.Name, outdoor.revision.Title, null, Format(outdoor.revision.StartsAtUtc, outdoor.revision.TimeZoneId),
            $"/src/pages/member/explore/explore.html?booking={outdoor.booking.PublicId}#my-bookings");
    }

    private static string Format(DateTime utc, string zoneId)
    {
        if (!TimeZoneInfo.TryFindSystemTimeZoneById(zoneId, out var zone)) zone = TimeZoneInfo.Utc;
        var local = TimeZoneInfo.ConvertTimeFromUtc(utc, zone);
        return $"{local:ddd, dd MMM yyyy HH:mm} ({zone.Id})";
    }
}
