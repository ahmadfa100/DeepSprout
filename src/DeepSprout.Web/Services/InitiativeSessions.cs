using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;
using System.Text.RegularExpressions;

namespace DeepSprout.Web.Services;

internal static class InitiativeSessions
{
    internal const string SessionResource = "session.Session";
    internal const string RegistrationResource = "session.SessionRegistration";
    internal const string NoticeVersion = "session-participation-v1";
    internal const string Notice = "I agree to attend in my selected mode and follow the Institution's participation instructions.";

    internal sealed class SessionRow
    {
        public required Session Session { get; init; }
        public required Initiative Initiative { get; init; }
        public required InitiativeRevision Terms { get; init; }
        public required Organization Institution { get; init; }
        public int OnlineUsed { get; init; }
        public int InPersonUsed { get; init; }
        public string? HostName { get; init; }
    }

    internal static IQueryable<Session> Rows(DeepSproutV5DbContext db) =>
        db.Session.Where(row => row.InitiativeId != null && row.ExperienceId == null && row.Purpose == "Session" &&
            row.MeetingAudience == null && row.MeetingAudiencePersonId == null);

    internal static IQueryable<SessionRegistration> Active(DeepSproutV5DbContext db) =>
        db.SessionRegistration.Where(row => row.Status == "Pending" || row.Status == "Confirmed");

    internal static IQueryable<SessionRow> Read(DeepSproutV5DbContext db) =>
        from session in Rows(db).AsNoTracking()
        join initiative in db.Set<Initiative>() on session.InitiativeId equals (long?)initiative.Id
        join terms in db.Set<InitiativeRevision>()
            on new { initiative.CurrentRevisionId, InitiativeId = initiative.Id }
            equals new { CurrentRevisionId = (long?)terms.Id, terms.InitiativeId }
        join institution in db.Set<Organization>() on initiative.InstitutionId equals institution.Id
        select new SessionRow { Session = session, Initiative = initiative, Terms = terms, Institution = institution,
            HostName = db.Person.Where(person => person.Id == session.HostPersonId && person.Status == "Active" &&
                (session.HostStaffAppointmentId != null ? db.StaffAppointment.Any(staff =>
                    staff.Id == session.HostStaffAppointmentId && staff.PersonId == person.Id && staff.InitiativeId == initiative.Id &&
                    staff.Status == "Active" && staff.EndedAtUtc == null) :
                 db.OrganizationMember.Any(member => member.OrganizationId == institution.Id && member.PersonId == person.Id &&
                    member.Status == "Active" && member.RevokedAtUtc == null))).Select(person => person.DisplayName).FirstOrDefault(),
            OnlineUsed = Active(db).Count(row => row.SessionId == session.Id && row.Mode == "Online"),
            InPersonUsed = Active(db).Count(row => row.SessionId == session.Id && row.Mode == "InPerson") };

    internal static IQueryable<InitiativeApplication> Admitted(DeepSproutV5DbContext db, long actor) =>
        db.Set<InitiativeApplication>().Where(row => row.PersonId == actor && row.Status == "Accepted" &&
            row.AcceptedAtUtc != null && row.EndedAtUtc == null);

    internal static bool Allows(string sessionMode, string requested) =>
        requested is "Online" or "InPerson" && (sessionMode == requested || sessionMode == "Hybrid");

    internal static bool FitsInitiative(string? delivery, string mode) =>
        mode is "Online" or "InPerson" or "Hybrid" &&
        (delivery == "Hybrid" || Mode(delivery) == mode);

    internal static string? Mode(string? value) => value is "In-person" or "Face-to-Face" ? "InPerson" : value;

    internal sealed record Location(string? City, string? Address, string? Room, double? Latitude,
        double? Longitude, string? Arrival);

    internal static Location? VenueDetails(Session session) => InitiativeWork.Read<Location>(session.LocationJson);

    internal static bool ValidLocation(Location? location) => location is null ||
        location.City?.Length is not > 120 && location.Address?.Length is not > 500 &&
        location.Room?.Length is not > 120 && location.Arrival?.Length is not > 1000 &&
        (location.Latitude is null && location.Longitude is null ||
         location.Latitude is >= -90 and <= 90 && location.Longitude is >= -180 and <= 180);

    internal static DateTime ReleaseAt(Session session, InitiativeRevision terms, DateTime registered)
    {
        var start = session.StartsAtUtc;
        var policy = InitiativeTerms.Read(terms.PublishedSnapshotJson)?.LinkPolicy;
        if (policy == "confirmed") return registered;
        if (policy != "day") return start.AddHours(-24);
        if (!TimeZoneInfo.TryFindSystemTimeZoneById(session.TimeZoneId, out var zone)) zone = TimeZoneInfo.Utc;
        var morning = TimeZoneInfo.ConvertTimeFromUtc(start, zone).Date.AddHours(8);
        // Move through a daylight-saving gap to the first available local minute.
        while (zone.IsInvalidTime(morning)) morning = morning.AddMinutes(1);
        var utc = TimeZoneInfo.ConvertTimeToUtc(morning, zone);
        return utc < start ? utc : start;
    }

    internal static bool CanJoin(Session session, InitiativeRevision terms, SessionRegistration registration, DateTime now) =>
        registration is { Status: "Confirmed", Mode: "Online" } && Allows(session.Mode, "Online") &&
        FitsInitiative(terms.ParticipationMode, session.Mode) &&
        session.Status == "Published" && session.EndsAtUtc > now && ReleaseAt(session, terms, registration.RegisteredAtUtc) <= now;

    internal static DateTime? LocalTime(DateTime? value, TimeZoneInfo timeZone) =>
        value is DateTime { Kind: DateTimeKind.Unspecified } time && !timeZone.IsInvalidTime(time) && !timeZone.IsAmbiguousTime(time)
            ? TimeZoneInfo.ConvertTimeToUtc(time, timeZone) : null;

    internal static string? PublicationError(Session session)
    {
        var errors = PublicationErrors(session);
        return errors.Count == 0 ? null : string.Join(" ", errors);
    }

    internal static List<string> PublicationErrors(Session session)
    {
        var errors = new List<string>();
        if (string.IsNullOrWhiteSpace(session.Title) || session.Title == "Untitled session" ||
            Uri.TryCreate(session.Title, UriKind.Absolute, out var titleUrl) && titleUrl.Scheme is "http" or "https")
            errors.Add("Enter a session title. Put the URL in Meeting Invitation Link.");
        if (!TimeZoneInfo.TryFindSystemTimeZoneById(session.TimeZoneId, out _))
            errors.Add("Choose a valid session time zone.");
        if (InitiativeWork.Read<InitiativeBuilderSessions.DraftSchedule>(session.DraftScheduleJson) is { } schedule)
        {
            if (string.IsNullOrWhiteSpace(schedule.Date)) errors.Add("Enter the session date.");
            if (string.IsNullOrWhiteSpace(schedule.Time)) errors.Add("Enter a start time.");
            if (string.IsNullOrWhiteSpace(schedule.EndTime)) errors.Add("Enter an end time.");
            if (!string.IsNullOrWhiteSpace(schedule.Date) && !string.IsNullOrWhiteSpace(schedule.Time) &&
                !string.IsNullOrWhiteSpace(schedule.EndTime))
                errors.Add("Enter valid local times with the end after the start.");
        }
        if (Allows(session.Mode, "Online"))
        {
            if (MeetingLink(session.ProtectedLinkRef) is null) errors.Add("Enter a valid meeting invitation link.");
            if (session.OnlineCapacity is not (>= 1 and <= 1000)) errors.Add("Enter an online seat capacity from 1 to 1000.");
        }
        if (Allows(session.Mode, "InPerson") && string.IsNullOrWhiteSpace(session.Venue))
            errors.Add("Enter the on-site venue.");
        return errors;
    }

    internal static string State(Session session, bool operational, DateTime now, int onlineUsed, int inPersonUsed)
    {
        if (session.Status == "Cancelled") return "Cancelled";
        if (session.Status == "Completed" || session.Status == "Published" && session.StartsAtUtc <= now) return "Closed";
        if (session.Status != "Published" || !operational) return "Unavailable";
        var online = Allows(session.Mode, "Online") && (session.OnlineCapacity is null || onlineUsed < session.OnlineCapacity);
        var inPerson = Allows(session.Mode, "InPerson") && (session.InPersonCapacity is null || inPersonUsed < session.InPersonCapacity);
        return online || inPerson ? "Open" : "Full";
    }

    internal static object View(SessionRow row, bool operational, DateTime now) => new
    {
        id = row.Session.PublicId, initiativeId = row.Initiative.PublicId, initiative = row.Terms.Title,
        institutionId = row.Institution.PublicId, organizer = row.Institution.Name, row.Session.Title, row.Session.Status,
        initiativeMode = row.Terms.ParticipationMode, row.Session.Mode, row.Session.TimeZoneId,
        row.Session.Description, row.HostName, startsAtUtc = row.Session.DraftScheduleJson == null ? InitiativeWork.Utc(row.Session.StartsAtUtc) : null,
        endsAtUtc = row.Session.DraftScheduleJson == null ? InitiativeWork.Utc(row.Session.EndsAtUtc) : null,
        row.Session.Venue, location = VenueDetails(row.Session), row.Session.OnlineCapacity,
        row.Session.InPersonCapacity, row.OnlineUsed, row.InPersonUsed, row.Session.CancelReason,
        registrationState = State(row.Session, operational, now, row.OnlineUsed, row.InPersonUsed),
        version = InitiativeWork.Version(row.Session.RowVersion)
    };

    internal static object Registration(SessionRegistration row, bool canCancel) => new
    {
        id = row.PublicId, row.Mode, row.Status, registeredAtUtc = InitiativeWork.Utc(row.RegisteredAtUtc),
        cancelledAtUtc = InitiativeWork.Utc(row.CancelledAtUtc), canCancel
    };

    internal static bool CanCancel(Session session, SessionRegistration row, DateTime now) =>
        row.Status is "Pending" or "Confirmed" && session.Status == "Published" && session.StartsAtUtc > now;

    internal static string? MeetingLink(string? value)
    {
        if (value is null || value.Length > 2000 || value.Any(char.IsWhiteSpace) || value.Any(char.IsControl) ||
            value.Contains('\\') || !Uri.TryCreate(value, UriKind.Absolute, out var link) ||
            link.Scheme != Uri.UriSchemeHttps || link.UserInfo.Length != 0 || !link.IsDefaultPort || value.Contains('#'))
            return null;
        var host = link.IdnHost;
        var path = Uri.UnescapeDataString(link.AbsolutePath);
        var valid = host switch
        {
            "meet.google.com" => Regex.IsMatch(path, @"\A/[a-z]{3}-[a-z]{4}-[a-z]{3}/?\z"),
            "teams.microsoft.com" or "teams.live.com" => Regex.IsMatch(path,
                @"\A/(?:l/meetup-join/19:[A-Za-z0-9_-]+@thread\.(?:skype|v2)/0|meet/[0-9]{8,24})/?\z"),
            _ => (host == "zoom.us" || host.EndsWith(".zoom.us", StringComparison.Ordinal)) &&
                Regex.IsMatch(path, @"\A/(?:(?:j|wc/join)/[0-9]{9,11}|my/[A-Za-z][A-Za-z0-9._-]{4,63})/?\z")
        };
        return valid ? link.AbsoluteUri : null;
    }
}
