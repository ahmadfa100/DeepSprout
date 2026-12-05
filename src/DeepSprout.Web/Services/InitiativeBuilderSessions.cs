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

    // Only an explicit ID can claim an operational record. Old published cards may describe
    // manually created sessions, so merely revising their parent never creates another session.
    internal static async Task<(InitiativeDraft Draft, string? Error)> Save(
        DeepSproutV5DbContext db, Initiative initiative, InitiativeDraft input, InitiativeDraft? previous,
        DateTime now, long actor, bool publishing, DateTime? starts, DateTime? ends, CancellationToken ct)
    {
        var existing = await Rows(db).Where(row => row.InitiativeId == initiative.Id).ToDictionaryAsync(row => row.PublicId, ct);
        var cards = new List<InitiativeComponent?>();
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
                var zoneId = input.Timezone ?? "UTC";
                if (!TimeZoneInfo.TryFindSystemTimeZoneById(zoneId, out var zone))
                    return (input, "Choose a valid time zone for the session.");
                var start = ParseLocal(card.Date, card.Time, zone);
                var end = ParseLocal(card.Date, card.EndTime, zone);
                var complete = start != null && end > start;
                var location = new Location(card.MapCenter, card.Address, card.Room, card.Latitude, card.Longitude, card.Arrival);
                if (!ValidLocation(location)) return (input, "Enter a valid session location.");
                var online = Allows(mode, "Online");
                var inPerson = Allows(mode, "InPerson");
                var meeting = string.IsNullOrWhiteSpace(card.Meeting) ? null : MeetingLink(card.Meeting.Trim());
                if (online && meeting is null && !string.IsNullOrWhiteSpace(card.Meeting) && !card.Planned)
                    return (input, "Paste a valid HTTPS Google Meet, Zoom or Microsoft Teams invitation link.");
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
            }
            if (publishing && session!.Status == "Draft" && session.PublishWithInitiative &&
                session.Title != "Untitled session" && PublicationError(session) is null &&
                session.StartsAtUtc > now && session.StartsAtUtc >= starts && session.EndsAtUtc <= ends)
            {
                session.Status = "Published";
                if (session.Id != 0)
                    InitiativeWork.Audit(db, SessionResource, session.Id, actor, "Representative", "SessionPublished",
                        "Draft", "Published", null, now);
            }
            cards.Add(new InitiativeComponent { Id = id.ToString(), ResourceId = id.ToString(), Type = "Session",
                Planned = session!.Status != "Published", Publish = session.PublishWithInitiative, Expanded = card.Expanded });
        }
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

    internal static InitiativeDraft Hydrate(InitiativeDraft draft, IReadOnlyDictionary<Guid, Session> sessions)
    {
        var cards = (draft.Components ?? []).Select(card =>
        {
            if (card?.Type != "Session") return card;
            if (!Guid.TryParse(card.ResourceId, out var id) || !sessions.TryGetValue(id, out var row))
                return card with { Meeting = null };
            var partial = InitiativeWork.Read<DraftSchedule>(row.DraftScheduleJson);
            if (!TimeZoneInfo.TryFindSystemTimeZoneById(row.TimeZoneId, out var zone)) zone = TimeZoneInfo.Utc;
            var start = TimeZoneInfo.ConvertTimeFromUtc(row.StartsAtUtc, zone);
            var end = TimeZoneInfo.ConvertTimeFromUtc(row.EndsAtUtc, zone);
            var location = VenueDetails(row);
            return card with
            {
                Title = row.Title, Description = row.Description, Format = row.Mode == "InPerson" ? "In-person" : row.Mode,
                Date = partial is null ? start.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture) : partial.Date,
                Time = partial is null ? start.ToString("HH:mm", CultureInfo.InvariantCulture) : partial.Time,
                EndTime = partial is null ? end.ToString("HH:mm", CultureInfo.InvariantCulture) : partial.EndTime,
                Planned = row.Status != "Published" && !row.PublishWithInitiative, Publish = row.PublishWithInitiative,
                Meeting = MeetingLink(row.ProtectedLinkRef), Venue = row.Venue, Address = location?.Address, Room = location?.Room,
                MapCenter = location?.City, Latitude = location?.Latitude, Longitude = location?.Longitude, Arrival = location?.Arrival,
                OnlineCapacity = row.OnlineCapacity, InPersonCapacity = row.InPersonCapacity, AttendanceRequired = row.AttendanceRequired
            };
        });
        return draft with { Components = cards.ToArray() };
    }

    private static DateTime? ParseLocal(string? date, string? time, TimeZoneInfo zone) =>
        DateTime.TryParseExact($"{date} {time}", "yyyy-MM-dd HH:mm", CultureInfo.InvariantCulture,
            DateTimeStyles.None, out var local) ? LocalTime(local, zone) : null;

    private static Guid LegacyId(Guid initiative, string? card, int index) =>
        new(SHA256.HashData(Encoding.UTF8.GetBytes($"{initiative:N}:{card ?? index.ToString(CultureInfo.InvariantCulture)}")).AsSpan(0, 16));
}
