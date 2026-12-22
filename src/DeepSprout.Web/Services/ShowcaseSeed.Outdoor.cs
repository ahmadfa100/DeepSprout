using System.Security.Cryptography;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    private const string BookingKind = OutdoorActivityBookings.BookingKind;
    private const string ActivityKind = OutdoorActivityBookings.ActivityKind;

    private async Task SeedOutdoor()
    {
        await PastCamp();
        await CurrentCamp();
    }

    private OutdoorActivityDraft CampDraft(string title, string objective, string description, DateOnly first, DateOnly opens, DateOnly closes,
        int capacity, ActivityScheduleItem[] sessions, string meetingPoint) => new()
    {
        Kind = "Camp", Title = title, Category = "Conservation and field learning", Description = description, Objective = objective,
        Cover = "assets/home-redesign/forest-hike.jpg", CoverAlt = "Volunteers walking a forest trail in northern Jordan",
        Venue = "Dibeen Forest Reserve — Visitor Centre", MeetingPoint = meetingPoint,
        Address = "Dibeen Forest Reserve, Jerash–Ajloun road, Jerash Governorate", City = "Jerash", Country = "Jordan", Timezone = Zone,
        Transport = "Green Horizons coach from the Field Centre in Ajloun (departs 06:45) and from the 7th Circle, Amman (departs 06:00).",
        Accessibility = "Moderate walking on forest trails and uneven ground, about 8 km per day. Contact us about adjustments.",
        Audience = "Young adults (18–35)", MinAge = 18, MaxAge = 35,
        Eligibility = "Participants aged 18–35 who can walk 8 km on uneven terrain. Priority for Environmental Field Leadership participants.",
        Safety = "Mandatory safety briefing. Closed hiking boots, 3 L of water, sun protection. Trained first aider and radio on site.",
        Contact = "Nadia Al-Zubi, Field Operations Supervisor — +962 7 9555 0193 (camp days only)",
        Consent = "I confirm I am fit for moderate hiking, will follow the field supervisor's safety instructions, and agree to the use of my attendance and field records for this program.",
        Start = first.ToString("yyyy-MM-dd"), End = first.AddDays(1).ToString("yyyy-MM-dd"),
        RegistrationOpen = opens.ToString("yyyy-MM-dd"), RegistrationClose = closes.ToString("yyyy-MM-dd"),
        Capacity = capacity, Waitlist = true, OfferHours = 24, Approval = false, Cost = new ActivityPrice("Free", null, null),
        CancellationPolicy = new ActivityCancellation("before-start"),
        Cancellation = "Cancel any time before the camp starts so the place can be offered to the waiting list.",
        Sessions = sessions,
        Completion = "Attend all four required sessions and meet each field criterion.",
        CompletionRule = new ActivityCompletion("all-required", 0, null, sessions.Select(item => item.Id!).ToArray())
    };

    private static ActivityScheduleItem[] CampSessions(DateOnly first, string[] titles, string[] criteria) =>
    [
        new("day1-am", titles[0], first.ToString("yyyy-MM-dd"), "08:00", "12:30", null, "In-person", true, criteria[0], new ActivityCheckIn("window", 30, 60), null),
        new("day1-pm", titles[1], first.ToString("yyyy-MM-dd"), "13:30", "17:00", null, "In-person", true, criteria[1], new ActivityCheckIn("window", 30, 60), null),
        new("day2-am", titles[2], first.AddDays(1).ToString("yyyy-MM-dd"), "08:00", "12:00", null, "In-person", true, criteria[2], new ActivityCheckIn("window", 30, 60), null),
        new("day2-pm", titles[3], first.AddDays(1).ToString("yyyy-MM-dd"), "12:30", "14:00", null, "In-person", true, criteria[3], new ActivityCheckIn("window", 30, 60), null),
    ];

    // Publishes through the same validation and schedule code as the Outdoor Activity builder, at the publication time.
    private async Task<(Experience Activity, ExperienceRevision Terms, List<Session> Sessions)> PublishCamp(Guid id, OutdoorActivityDraft draft,
        DateTime publishedAt, long? initiative)
    {
        var rep = P("samer");
        var terms = OutdoorActivityTerms.Validate(draft, publishedAt, out var error)
            ?? throw new InvalidOperationException("Showcase camp failed builder validation: " + error);
        var activity = await Save(new Experience
        {
            PublicId = id, OrganizationId = green.Id, Kind = "Camp", Status = "Draft", InitiativeId = initiative, CreatedAtUtc = publishedAt.AddDays(-3)
        });
        terms.ExperienceId = activity.Id;
        terms.RevisionNo = 1;
        terms.ConsentNoticeVersion = Guid.NewGuid().ToString("D");
        terms.PublishedByPersonId = rep.Id;
        terms.PublishedAtUtc = publishedAt;
        terms.CreatedAtUtc = publishedAt;
        await Save(terms);
        activity.CurrentRevisionId = terms.Id;
        activity.Status = "Published";
        if (!await OutdoorActivitySchedule.Synchronize(db, activity, draft, null, rep.Id, publishedAt, ct))
            throw new InvalidOperationException("Showcase camp schedule could not be created.");
        db.Add(new AuditEvent
        {
            ActorPersonId = rep.Id, ActorCapacity = "Representative", ResourceKind = ActivityKind, ResourceId = activity.Id, Action = "Published",
            BeforeStatus = "Draft", AfterStatus = "Published", AtUtc = publishedAt, CreatedAtUtc = publishedAt,
            DetailJson = JsonSerializer.Serialize(new { organizerResponsibilityConfirmed = true, revision = 1 })
        });
        await db.SaveChangesAsync(ct);
        var sessions = await OutdoorActivitySchedule.Sessions(db, activity.Id).OrderBy(row => row.StartsAtUtc).ToListAsync(ct);
        return (activity, terms, sessions);
    }

    private async Task<StaffAppointment> CampSupervisor(Experience activity, DateOnly accepted, List<Session> sessions)
    {
        var nadia = P("nadia");
        var at = At(accepted, 12);
        var appointment = await Save(new StaffAppointment
        {
            PublicId = Guid.NewGuid(), ExperienceId = activity.Id, PersonId = nadia.Id, Role = "Supervisor", Status = "Active",
            NormalizedEmail = nadia.NormalizedEmail, TokenHash = SHA256.HashData(RandomNumberGenerator.GetBytes(32)),
            InvitedByPersonId = P("samer").Id, InvitedAtUtc = at.AddDays(-1), ExpiresAtUtc = at.AddDays(6), AcceptedAtUtc = at,
            CreatedAtUtc = at.AddDays(-1), CanManageCohorts = true
        });
        Audit("org.StaffAppointment", appointment.Id, nadia.Id, "Supervisor", "Accepted", "Pending", "Active", at);
        foreach (var session in sessions)
        {
            session.HostPersonId = nadia.Id;
            session.HostStaffAppointmentId = appointment.Id;
            db.Add(new SessionDuty { SessionId = session.Id, StaffAppointmentId = appointment.Id, Status = "Active",
                AssignedByPersonId = P("samer").Id, AssignedAtUtc = at.AddHours(1), CreatedAtUtc = at.AddHours(1) });
        }
        await db.SaveChangesAsync(ct);
        return appointment;
    }

    private async Task<ExperienceBooking> Book(Experience activity, ExperienceRevision terms, string key, DateTime at, string status,
        ProviderCohort? team = null)
    {
        var booking = await Save(new ExperienceBooking
        {
            PublicId = Guid.NewGuid(), ExperienceId = activity.Id, PersonId = P(key).Id, RevisionId = terms.Id, Status = status, Mode = "InPerson",
            ConsentAtUtc = at, BookedAtUtc = at, CreatedAtUtc = at, ConfirmedAtUtc = status == "Confirmed" ? at : null,
            QueuedAtUtc = status == "Queued" ? at : null, CohortId = team?.Id
        });
        BookingAudit(booking, key, status, null, at);
        return booking;
    }

    private void BookingAudit(ExperienceBooking booking, string key, string status, string? before, DateTime at, string? reason = null,
        long? actor = -1, string capacity = "Participant")
    {
        db.Add(new AuditEvent
        {
            ActorPersonId = actor == -1 ? P(key).Id : actor, ActorCapacity = capacity, ResourceKind = BookingKind, ResourceId = booking.Id,
            Action = status, BeforeStatus = before, AfterStatus = status, Reason = reason, AtUtc = at, CreatedAtUtc = at,
            DetailJson = JsonSerializer.Serialize(new { booking.PublicId, booking.ExperienceId, booking.RevisionId, booking.QueuedAtUtc,
                booking.OfferedAtUtc, booking.OfferExpiresAtUtc, booking.OfferRespondedAtUtc, booking.ConsentAtUtc }, Json)
        });
        Notify(booking.PersonId, BookingKind, booking.Id, "OutdoorActivity." + status, at, read: at < now.AddDays(-2));
    }

    private async Task PastCamp()
    {
        var first = Day(2026, 4, 23);
        var sessions = CampSessions(first,
            ["Arrival, safety briefing and site walk", "Native seedling planting — Zone 1", "Planting and watering — Zone 2", "Monitoring plan and closing circle"],
            ["Attend the full safety briefing and complete the site walk with your team.",
             "Plant and stake at least 15 native seedlings as a team, recorded on the planting sheet.",
             "Complete the Zone 2 planting and the watering rota for your team's plot.",
             "Contribute to the three-month monitoring plan and the closing reflection."]);
        var draft = CampDraft("Ajloun Forest Reforestation Camp — Spring 2026",
            "Restore a degraded slope with native oak and pistachio seedlings and train volunteers to monitor survival.",
            "A two-day volunteer camp with the reserve rangers: site preparation, planting 600 native seedlings, watering rotas and a monitoring plan.",
            first, Day(2026, 3, 22), Day(2026, 4, 19), 20, sessions, "Green Horizons Field Centre car park, Ajloun — coach departs 06:45");
        var (activity, terms, rows) = await PublishCamp(Guid.NewGuid(), draft, At(Day(2026, 3, 20), 10), null);
        var supervisor = await CampSupervisor(activity, Day(2026, 3, 25), rows);
        var team = await Save(new ProviderCohort { ExperienceId = activity.Id, SupervisorAppointmentId = supervisor.Id, Name = "Team Cedar",
            Status = "Closed", Capacity = 20, Description = "All spring camp volunteers.", CreatedAtUtc = At(Day(2026, 4, 20), 9) });
        string[] campers = ["sara", "hamza", "laith", "abdullah", "ruba", "aya", "hussein", "tala"];
        var nadia = P("nadia");
        var completed = 0;
        for (var i = 0; i < campers.Length; i++)
        {
            var key = campers[i];
            var booking = await Book(activity, terms, key, At(Day(2026, 3, 26).AddDays(i * 2), 20, 15), "Confirmed", team);
            var met = 0;
            for (var s = 0; s < rows.Count; s++)
            {
                var session = rows[s];
                var missed = key == "tala" && s >= 2;
                var status = missed ? "Absent" : s == 0 && i % 4 == 3 ? "Late" : "Present";
                var recordedAt = missed ? session.EndsAtUtc.AddMinutes(15) : session.StartsAtUtc.AddMinutes(status == "Late" ? 22 : random.Next(-20, 5));
                var entry = await Save(new Attendance
                {
                    SessionId = session.Id, PersonId = P(key).Id, BookingId = booking.Id, Status = status,
                    Method = missed ? "ManualException" : "QrScan", MethodReason = missed ? "Left after day one for a family emergency." : null,
                    RecordedByPersonId = nadia.Id, RecordedAtUtc = recordedAt, CreatedAtUtc = recordedAt,
                    OutcomeCode = missed ? null : "Completed", OutcomeNotes = missed ? null : "Session criterion met."
                });
                Audit(AttendanceQrService.Resource, entry.Id, nadia.Id, "Supervisor", "AttendanceRecorded", null, status, recordedAt,
                    new { sessionId = session.PublicId, activityId = activity.PublicId, bookingId = booking.PublicId, method = entry.Method });
                if (!missed)
                {
                    met++;
                    Audit(AttendanceQrService.Resource, entry.Id, nadia.Id, "Supervisor", "CampSessionOutcome", null, "Completed",
                        session.EndsAtUtc.AddMinutes(30), new { activityId = activity.PublicId, sessionId = session.PublicId,
                            bookingId = booking.PublicId, terms.RevisionNo, criteria = sessions[s].Criteria }, "Session criterion met.");
                }
            }
            var result = met == rows.Count ? "Completed" : "NotMet";
            if (result == "Completed") completed++;
            var evaluated = At(first.AddDays(3), 11);
            var completion = await Save(new Completion
            {
                PublicId = Guid.NewGuid(), Kind = "Camp", PersonId = P(key).Id, BookingId = booking.Id, Status = result,
                EvaluatorPersonId = P("samer").Id, EvaluatedAtUtc = evaluated, CreatedAtUtc = evaluated,
                // The same basis the Representative's decision records, including the birdhouse policy that is still pending owner approval.
                BasisJson = JsonSerializer.Serialize(new
                {
                    activityId = activity.PublicId, bookingId = booking.PublicId, revisionId = terms.Id, version = terms.RevisionNo,
                    rule = new { kind = "all-required", required = rows.Count, sessions = rows.Select(row => row.PublicId) },
                    met, reason = result == "Completed" ? "All four required sessions attended and criteria met." : "Did not attend the day-two sessions.",
                    birdhousePolicy = OutdoorCampCompletion.PendingBirdhousePolicy
                }, OutdoorActivityTerms.Json)
            });
            Audit(OutdoorCampCompletion.Resource, completion.Id, P("samer").Id, "Representative", "CampCompletionDecided", null, result, evaluated);
        }
        foreach (var session in rows) session.Status = "Completed";
        activity.Status = "Completed";
        db.Add(new AuditEvent { ActorPersonId = P("samer").Id, ActorCapacity = "Representative", ResourceKind = ActivityKind, ResourceId = activity.Id,
            Action = "Completed", BeforeStatus = "Published", AfterStatus = "Completed", AtUtc = At(first.AddDays(4), 9), CreatedAtUtc = At(first.AddDays(4), 9) });
        await Save(new OperationalReport
        {
            PublicId = Guid.NewGuid(), Kind = "ProviderSupervisor", ExperienceId = activity.Id, AuthorPersonId = nadia.Id,
            PeriodStartDate = first, PeriodEndDate = first.AddDays(1), Status = "Submitted", SubmittedAtUtc = At(first.AddDays(3), 16),
            CreatedAtUtc = At(first.AddDays(3), 14),
            BodyJson = JsonSerializer.Serialize(new
            {
                observations = "Eight volunteers planted 612 native seedlings (Quercus calliprinos and Pistacia palaestina) across two zones; the watering rota is agreed with the rangers.",
                issues = "One participant left after day one for a family emergency. Heat on day one afternoon required an extra shade break.",
                recommendations = "Start planting at 07:30 in future spring camps and add a second water point in Zone 2."
            }, Json),
            MetricsSnapshotJson = JsonSerializer.Serialize(new { bookings = campers.Length, attendees = campers.Length, completions = completed, notMet = campers.Length - completed }, Json)
        });
    }

    private async Task CurrentCamp()
    {
        var first = Day(2027, 1, 7);
        var sessions = CampSessions(first,
            ["Arrival, safety briefing and transect survey", "Stream sampling and biodiversity log", "Seedling protection and reforestation", "Findings circle and field certificates"],
            ["Complete the safety briefing and survey your team's 100 m transect with all ten quadrats recorded on the data sheet.",
             "Collect and label water samples at points C1–C3 and log at least 15 species with photos.",
             "Install protective guards around 40 oak seedlings in Zone B and record each guard's GPS point.",
             "Present your team's three key findings and agree the actions for the field research report."]);
        var draft = CampDraft("Dibeen Forest Conservation and Field-Learning Camp",
            "Collect the field data for the Environmental Field Leadership research report and carry out practical conservation work with the reserve rangers.",
            "Two days of guided fieldwork in the Dibeen Forest Reserve: biodiversity transects, stream water sampling, seedling protection and a findings circle with the reserve manager. Meals and field equipment are provided.",
            first, Day(2026, 11, 20), Day(2027, 1, 4), 12, sessions, "Green Horizons Field Centre car park, Ajloun — coach departs 06:45; Amman pick-up at the 7th Circle at 06:00");
        var (activity, terms, rows) = await PublishCamp(campId, draft, At(Day(2026, 11, 18), 10), cohortE.Row.Id);
        var supervisor = await CampSupervisor(activity, Day(2026, 11, 19), rows);
        var oak = await Save(new ProviderCohort { ExperienceId = activity.Id, SupervisorAppointmentId = supervisor.Id, Name = "Team Oak",
            Status = "Active", Capacity = 6, Description = "Transects and seedling protection (Zone B).", CreatedAtUtc = At(Day(2026, 12, 6), 10) });
        var wadi = await Save(new ProviderCohort { ExperienceId = activity.Id, SupervisorAppointmentId = supervisor.Id, Name = "Team Wadi",
            Status = "Active", Capacity = 6, Description = "Stream sampling and biodiversity log.", CreatedAtUtc = At(Day(2026, 12, 6), 10) });

        string[] early = ["abdullah", "ruba", "aya", "hussein", "tala", "sara", "laith", "yara", "salma", "majd", "mustafa", "qais"];
        var bookings = new Dictionary<string, ExperienceBooking>();
        for (var i = 0; i < early.Length; i++)
            bookings[early[i]] = await Book(activity, terms, early[i], At(Day(2026, 11, 20).AddDays(i / 2), 18, 10 + i * 3), "Confirmed",
                early[i] == "majd" ? null : i % 2 == 0 ? oak : wadi);
        string[] queue = ["ghaida", "mais", "hamza", "ahmad"];
        for (var i = 0; i < queue.Length; i++)
            bookings[queue[i]] = await Book(activity, terms, queue[i], At(Day(2026, 11, 28).AddDays(i), 21, 5), "Queued");

        // Majd cancels; the first queued person lets the 24-hour offer lapse; the next accepts.
        var majd = bookings["majd"];
        var cancelled = At(Day(2026, 12, 3), 9, 30);
        majd.Status = "Cancelled";
        majd.CancelledAtUtc = cancelled;
        majd.CancelReason = "Family travel abroad over the camp dates.";
        BookingAudit(majd, "majd", "Cancelled", "Confirmed", cancelled, majd.CancelReason);
        var ghaida = bookings["ghaida"];
        ghaida.Status = "Offered";
        ghaida.OfferedAtUtc = cancelled.AddMinutes(1);
        ghaida.OfferExpiresAtUtc = cancelled.AddHours(24);
        BookingAudit(ghaida, "ghaida", "Offered", "Queued", cancelled.AddMinutes(1), actor: null, capacity: "System");
        ghaida.Status = "OfferExpired";
        ghaida.OfferRespondedAtUtc = cancelled.AddHours(24);
        BookingAudit(ghaida, "ghaida", "OfferExpired", "Offered", cancelled.AddHours(24), actor: null, capacity: "System");
        var mais = bookings["mais"];
        mais.Status = "Offered";
        mais.OfferedAtUtc = cancelled.AddHours(24).AddMinutes(1);
        mais.OfferExpiresAtUtc = cancelled.AddHours(48);
        BookingAudit(mais, "mais", "Offered", "Queued", cancelled.AddHours(24).AddMinutes(1), actor: null, capacity: "System");
        mais.Status = "Confirmed";
        mais.OfferRespondedAtUtc = cancelled.AddHours(34);
        mais.ConfirmedAtUtc = cancelled.AddHours(34);
        mais.CohortId = wadi.Id;
        BookingAudit(mais, "mais", "Confirmed", "Offered", cancelled.AddHours(34));
        await db.SaveChangesAsync(ct);
    }
}
