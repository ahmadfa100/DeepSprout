using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;
using static DeepSprout.Web.Services.InitiativeSessions;

namespace DeepSprout.Web.Services;

internal static class InitiativeBuilderSessions
{
    internal sealed record DraftSchedule(string? Date, string? Time, string? EndTime, string? EndDate = null);
    internal sealed record TeamChange(Session Row, long? PreviousHost, long? PreviousAppointment, StaffAppointment[]? Supervisors);

    // Only an explicit ID can claim an operational record. Old published cards may describe
    // manually created sessions, so merely revising their parent never creates another session.
    internal static async Task<(InitiativeDraft Draft, string? Error)> Save(
        DeepSproutV5DbContext db, Initiative initiative, InitiativeDraft input, InitiativeDraft? previous,
        DateTime now, long actor, bool publishing, DateTime? starts, DateTime? ends, CancellationToken ct,
        List<TeamChange> teamChanges, List<Session>? publications = null)
    {
        var existing = await Rows(db).Where(row => row.InitiativeId == initiative.Id).ToDictionaryAsync(row => row.PublicId, ct);
        var cards = new List<InitiativeComponent?>();
        var blockers = new List<string>();
        var seen = new HashSet<Guid>();
        var oldCards = previous?.Components ?? [];
        var oldIds = oldCards.Where(c => c?.Type == "Session" && Guid.TryParse(c.ResourceId, out _))
            .Select(c => Guid.Parse(c!.ResourceId!)).ToHashSet();
        foreach (var (card, index) in (input.Components ?? []).Select((card, index) => (card, index)))
        {
            if (card?.Type != "Session")
            {
                cards.Add(card is null ? null : card with { Meeting = null });
                continue;
            }
            if (initiative.Status != "Draft" && card.ResourceId is null &&
                oldCards.Any(old => old?.Type == "Session" && old.ResourceId is null && old.Id == card.Id))
            {
                cards.Add(card with { Meeting = null, Publish = false });
                continue;
            }

            var id = Guid.TryParse(card.ResourceId ?? card.Id, out var explicitId) && explicitId != Guid.Empty
                ? explicitId : LegacyId(initiative.PublicId, card.Id, index);
            if (!seen.Add(id)) return (input, "Each session can appear only once in the builder.");
            var found = existing.TryGetValue(id, out var session);
            if (!found)
            {
                if (await db.Session.AnyAsync(row => row.PublicId == id, ct))
                    return (input, "A session identifier belongs to another resource.");
                session = new Session { PublicId = id, InitiativeId = initiative.Id, Purpose = "Session", Status = "Draft",
                    CreatedAtUtc = now };
                db.Add(session);
            }

            // Referenced cards hydrate from SQL. After publication, edits happen in Sessions & Workshops.
            if (found && initiative.Status == "Draft" && !publishing && session is
                { Status: "Cancelled", CancelReason: "Removed from the Initiative Builder" })
            {
                session.Status = "Draft";
                session.CancelledAtUtc = null;
                session.CancelReason = null;
                InitiativeWork.Audit(db, SessionResource, session.Id, actor, "Representative", "SessionDraftRestored",
                    "Cancelled", "Draft", null, now);
            }
            if (!found || initiative.Status == "Draft" && !publishing)
            {
                var mode = Mode(card.Format) ?? (Mode(input.DeliveryMode) == "InPerson" ? "InPerson" : "Online");
                if (input.DeliveryMode != null && !FitsInitiative(input.DeliveryMode, mode))
                    return (input, $"The delivery mode for “{card.Title ?? "Untitled session"}” does not fit this Initiative.");
                var zoneId = card.Timezone ?? input.Timezone ?? "UTC";
                if (!TimeZoneInfo.TryFindSystemTimeZoneById(zoneId, out var zone))
                    return (input, "Choose a valid time zone for the session.");
                var start = ParseLocal(card.Date, card.Time, zone);
                var end = ParseLocal(card.Date, card.EndTime, zone);
                var complete = start != null && end > start;
                var location = new Location(card.MapCenter, card.Address, card.Room, card.Latitude, card.Longitude, card.Arrival);
                if (!ValidLocation(location)) return (input, "Enter a valid session location.");
                var online = Allows(mode, "Online");
                var inPerson = Allows(mode, "InPerson");
                var meeting = string.IsNullOrWhiteSpace(card.Meeting) ? null : card.Meeting.Trim();
                session!.Title = string.IsNullOrWhiteSpace(card.Title) ? "Untitled session" : card.Title.Trim();
                session.Description = card.Description?.Trim();
                session.Mode = mode;
                session.TimeZoneId = zoneId;
                // Incomplete drafts have no public schedule. SQL's required date pair is hidden until ready.
                session.StartsAtUtc = complete ? start!.Value : DateTime.UnixEpoch;
                session.EndsAtUtc = complete ? end!.Value : DateTime.UnixEpoch.AddMinutes(1);
                session.DraftScheduleJson = complete ? null : JsonSerializer.Serialize(new DraftSchedule(card.Date, card.Time, card.EndTime), InitiativeWork.Json);
                session.PublishWithInitiative = !card.Planned && card.Publish;
                session.ProtectedLinkRef = online ? meeting : null;
                session.Venue = inPerson ? card.Venue?.Trim() : null;
                session.LocationJson = inPerson ? JsonSerializer.Serialize(location, InitiativeWork.Json) : null;
                session.OnlineCapacity = online ? card.OnlineCapacity ?? card.Capacity : null;
                session.InPersonCapacity = inPerson ? card.InPersonCapacity ?? (card.OnlineCapacity is null ? card.Capacity : null) : null;
                session.AttendanceRequired = card.AttendanceRequired;
                var previousHost = session.HostPersonId;
                var previousAppointment = session.HostStaffAppointmentId;
                var host = await SessionTeam.Resolve(db, session, card.Host, actor, now, ct);
                if (host is null) return (input, $"Session {index + 1}: Select an active Session Host.");
                session.HostPersonId = host.Person;
                session.HostStaffAppointmentId = host.Appointment;
                var supervisors = card.AttendanceSupervisors;
                StaffAppointment[]? selected = null;
                if (supervisors is not null && !supervisors.ToHashSet()
                    .SetEquals(await SessionTeam.SelectedSupervisors(db, session.Id, ct)))
                {
                    selected = await SessionTeam.Supervisors(db, session, supervisors, now, ct);
                    if (selected is null) return (input, $"Session {index + 1}: Select active Attendance Supervisors.");
                }
                if (selected is not null || previousHost != host.Person || previousAppointment != host.Appointment)
                    teamChanges.Add(new(session, previousHost, previousAppointment, selected));
            }
            if (publishing && session!.Status == "Draft" && session.PublishWithInitiative)
            {
                var errors = PublicationErrors(session);
                if (session.HostPersonId is null) errors.Add("Select a Session Host.");
                else if (!await SessionTeam.Available(db, session, initiative.InstitutionId, now, ct))
                    errors.Add("Reassign the Session Host. Their appointment is unavailable.");
                if (!FitsInitiative(input.DeliveryMode, session.Mode))
                    errors.Add("Choose a format compatible with the initiative.");
                if (session.DraftScheduleJson is null &&
                    (session.StartsAtUtc <= now || session.StartsAtUtc < starts || session.EndsAtUtc > ends))
                    errors.Add("Schedule the session in the future and within the initiative period.");
                if (errors.Count == 0 && session.DraftScheduleJson is null &&
                    await SessionTeam.TeamConflict(db, session, session.HostPersonId, teamChanges.LastOrDefault(change =>
                        change.Row == session)?.Supervisors ?? [], ct) is { } clash)
                    errors.Add(clash);
                if (errors.Count > 0)
                    blockers.Add($"Session {index + 1}: {string.Join(" ", errors)}");
                else
                {
                    session.Status = "Published";
                    publications!.Add(session);
                }
            }
            cards.Add(new InitiativeComponent { Id = id.ToString(), ResourceId = id.ToString(), Type = "Session",
                Planned = session!.Status != "Published" && !session.PublishWithInitiative,
                Publish = session.PublishWithInitiative, Expanded = card.Expanded });
        }
        if (blockers.Count > 0) return (input, string.Join(" ", blockers));
        if (initiative.Status == "Draft" && !publishing)
            foreach (var removed in oldIds.Except(seen))
                if (existing.GetValueOrDefault(removed) is { Status: "Draft" } session)
                {
                    session.Status = "Cancelled";
                    session.CancelledAtUtc = now;
                    session.CancelReason = "Removed from the Initiative Builder";
                    InitiativeWork.Audit(db, SessionResource, session.Id, actor, "Representative", "SessionCancelled",
                        "Draft", "Cancelled", session.CancelReason, now);
                }
        return (input with { Components = cards.ToArray() }, null);
    }

    internal static async Task SaveTeam(DeepSproutV5DbContext db, List<TeamChange> team, long actor, DateTime now, CancellationToken ct)
    {
        foreach (var change in team)
        {
            await SessionTeam.RecordChange(db, change.Row, change.PreviousHost, change.PreviousAppointment, actor, now, false, ct);
            if (change.Supervisors is not null)
                await SessionTeam.SetSupervisors(db, change.Row, change.Supervisors, actor, now, ct);
        }
    }

    internal static async Task<InitiativeDraft> Hydrate(DeepSproutV5DbContext db, InitiativeDraft draft,
        IReadOnlyDictionary<Guid, Session> sessions, long actor, CancellationToken ct)
    {
        var cards = new List<InitiativeComponent?>();
        foreach (var card in draft.Components ?? [])
        {
            if (card?.Type != "Session")
            {
                cards.Add(card);
                continue;
            }
            if (!Guid.TryParse(card.ResourceId, out var id) || !sessions.TryGetValue(id, out var row))
            {
                cards.Add(card with { Meeting = null });
                continue;
            }
            var partial = InitiativeWork.Read<DraftSchedule>(row.DraftScheduleJson);
            if (!TimeZoneInfo.TryFindSystemTimeZoneById(row.TimeZoneId, out var zone)) zone = TimeZoneInfo.Utc;
            var start = TimeZoneInfo.ConvertTimeFromUtc(row.StartsAtUtc, zone);
            var end = TimeZoneInfo.ConvertTimeFromUtc(row.EndsAtUtc, zone);
            var location = VenueDetails(row);
            cards.Add(card with
            {
                Title = row.Title, Description = row.Description, Format = row.Mode == "InPerson" ? "In-person" : row.Mode,
                Timezone = row.TimeZoneId,
                Date = partial is null ? start.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : partial.Date,
                Time = partial is null ? start.ToString("HH:mm", CultureInfo.InvariantCulture) : partial.Time,
                EndTime = partial is null ? end.ToString("HH:mm", CultureInfo.InvariantCulture) : partial.EndTime,
                Planned = row.Status != "Published" && !row.PublishWithInitiative, Publish = row.PublishWithInitiative,
                Meeting = row.ProtectedLinkRef, Venue = row.Venue, Address = location?.Address, Room = location?.Room,
                MapCenter = location?.City, Latitude = location?.Latitude, Longitude = location?.Longitude, Arrival = location?.Arrival,
                OnlineCapacity = row.OnlineCapacity, InPersonCapacity = row.InPersonCapacity, AttendanceRequired = row.AttendanceRequired,
                Host = await SessionTeam.Selection(db, row, actor, ct),
                AttendanceSupervisors = await SessionTeam.SelectedSupervisors(db, row.Id, ct)
            });
        }
        return draft with { Components = cards.ToArray() };
    }

    private static DateTime? ParseLocal(string? date, string? time, TimeZoneInfo zone) =>
        DateTime.TryParseExact($"{date} {time}", "yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture,
            DateTimeStyles.None, out var local) ? LocalTime(local, zone) : null;

    private static Guid LegacyId(Guid initiative, string? card, int index) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes($"{initiative:N}:{card ?? index.ToString(CultureInfo.InvariantCulture)}")).AsSpan(0, 16));
}
