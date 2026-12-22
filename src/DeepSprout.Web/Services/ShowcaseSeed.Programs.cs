using System.Security.Cryptography;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;

namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    private const string ApplicationKind = "institution.InitiativeApplication";
    private Organization nebras = null!;
    private Organization green = null!;
    private Cohort cohortA = null!, cohortB = null!, cohortE = null!, cohortH1 = null!, cohortH2 = null!;
    private Initiative springUx = null!;
    private InitiativeRevision springUxTerms = null!;
    private PracticeVersion? drillVersion;

    private sealed class Cohort
    {
        public required Initiative Row { get; init; }
        public required InitiativeRevision Terms { get; init; }
        public required Person Rep { get; init; }
        public required string[] Roster { get; init; }
        public OperationalGroup Group { get; set; } = null!;
        public StaffAppointment Coach { get; set; } = null!;
        public StaffAppointment Supervisor { get; set; } = null!;
        public Dictionary<string, InitiativeApplication> Applications { get; } = new();
        public Dictionary<string, GroupMembership> Placements { get; } = new();
        public List<Session> Sessions { get; } = [];
        public List<Assignment> Tasks { get; } = [];
        public Dictionary<string, string> Outcomes { get; } = new();
        public List<(string Key, Attendance Entry)> Absences { get; } = [];
        public Person SupervisorPerson { get; set; } = null!;
    }

    private sealed record InitiativeSpec(string Title, string Topic, string Objective, string Summary, string Description,
        DateOnly Start, DateOnly End, DateOnly Opens, DateOnly Closes, DateOnly Published, string Delivery, string Audience,
        int Capacity, string Venue, string Requirements, string Completion, string Cover, (string Title, string Text, DateOnly Date)[] Milestones,
        string Coverage = "Amman");

    // ───────────────────────────── Institutions ─────────────────────────────

    private async Task SeedInstitutions()
    {
        nebras = await Institution(Nebras, "Amman", "programs@nebras-academy.test", "rania", "khaled",
            Day(2026, 1, 6), Day(2026, 1, 12), new()
            {
                ["institutionType"] = "Training center", ["sector"] = "Private",
                ["description"] = "Nebras Academy is a technology and career-development training centre in Amman. It runs cohort-based programs in software engineering, data and applied AI, with industry mentors and a careers service that connects graduates with Jordanian employers.",
                ["website"] = "https://nebras-academy.test", ["registrationNumber"] = "TC-2019-04417",
                ["issuingAuthority"] = "Technical and Vocational Skills Development Commission", ["phone"] = "+962 6 550 4417",
                ["representative"] = "Rania Al-Tamimi", ["position"] = "Director of Programs"
            });
        green = await Institution(Green, "Ajloun", "info@greenhorizons.test", "samer", "nadia",
            Day(2026, 2, 10), Day(2026, 2, 18), new()
            {
                ["institutionType"] = "Non-profit / NGO", ["sector"] = "Non-profit / civil society",
                ["description"] = "Green Horizons is an environmental society based in Ajloun. It trains young volunteers in field ecology, reforestation and water monitoring, and works with reserve managers on conservation projects in northern Jordan's forests.",
                ["website"] = "https://greenhorizons.test", ["registrationNumber"] = "NGO-AJL-2017-0093",
                ["issuingAuthority"] = "Ministry of Social Development — Registry of Associations", ["phone"] = "+962 2 642 0093",
                ["representative"] = "Samer Al-Khasawneh", ["position"] = "Executive Director"
            });
    }

    private async Task<Organization> Institution(string name, string city, string email, string repKey, string _,
        DateOnly applied, DateOnly approved, Dictionary<string, string> fields)
    {
        var rep = P(repKey);
        var submitted = At(applied, 11, 20);
        var decided = At(approved, 10, 5);
        fields["entityName"] = name;
        fields["city"] = city;
        fields["country"] = "JO";
        fields["officialEmail"] = email;
        var org = await Save(new Organization
        {
            PublicId = Guid.NewGuid(), Kind = "Institution", Name = name, Status = "Verified", CountryCode = "JO",
            HeadquartersCity = city, OfficialContactEmail = email, CreatedAtUtc = submitted,
            ProfileJson = JsonSerializer.Serialize(fields.Where(item => item.Key is "institutionType" or "sector" or "description" or "website")
                .ToDictionary(), Json)
        });
        await Save(new OrganizationMember { OrganizationId = org.Id, PersonId = rep.Id, Status = "Active",
            GrantedByPersonId = admin, GrantedAtUtc = decided, CreatedAtUtc = decided });
        var verification = await Save(new VerificationCase
        {
            PublicId = Guid.NewGuid(), Kind = "Institution", OrganizationId = org.Id, ApplicantPersonId = rep.Id, Status = "Approved",
            ClaimJson = JsonSerializer.Serialize(new { fields, audienceAges = new[] { "18-24", "25-34" }, declaredAtUtc = submitted }, Json),
            SubmittedAtUtc = submitted, DecidedByPersonId = admin, DecidedAtUtc = decided, CreatedAtUtc = submitted,
            DecisionReason = "Registration certificate, authorization letter and official contact details verified."
        });
        Audit("org.VerificationCase", verification.Id, rep.Id, "Representative", "Submitted", null, "Submitted", submitted);
        Audit("org.VerificationCase", verification.Id, admin, "Admin", "Decision", "Submitted", "Approved", decided,
            reason: verification.DecisionReason);
        db.Add(new Notification
        {
            PublicId = Guid.NewGuid(), RecipientPersonId = rep.Id, EventPublicId = Guid.NewGuid(), TemplateCode = "institution.verification.decision",
            ResourceKind = "org.VerificationCase", ResourceId = verification.Id, Status = "Read", ReadAtUtc = decided.AddHours(2),
            CreatedAtUtc = decided, ParamsJson = JsonSerializer.Serialize(new { status = "Approved" })
        });
        await db.SaveChangesAsync(ct);
        return org;
    }

    // ───────────────────────────── Initiatives ─────────────────────────────

    private async Task<Cohort> MakeInitiative(Organization org, string repKey, InitiativeSpec spec, string[] roster, bool completed,
        Func<Initiative, List<InitiativeComponent>>? extraComponents = null)
    {
        var rep = P(repKey);
        var published = At(spec.Published, 9, 30);
        var row = await Save(new Initiative { PublicId = Guid.NewGuid(), InstitutionId = org.Id, Status = "Draft", CreatedAtUtc = published.AddDays(-6) });
        var mode = InitiativeSessions.Mode(spec.Delivery)!;
        var components = spec.Milestones.Select(item => new InitiativeComponent
        {
            Id = Guid.NewGuid().ToString(), Type = "Structured Group Activity", Title = item.Title, Description = item.Text,
            Date = item.Date.ToString("yyyy-MM-dd"), Planned = false, Publish = true
        }).ToList();
        if (extraComponents is not null) components.AddRange(extraComponents(row));
        var draft = new InitiativeDraft
        {
            Title = spec.Title, Topic = spec.Topic, Objective = spec.Objective, Summary = spec.Summary, Description = spec.Description,
            Cover = new InitiativeCover(spec.Cover, spec.Title), Start = spec.Start.ToString("yyyy-MM-dd"), End = spec.End.ToString("yyyy-MM-dd"),
            Timezone = Zone, Audience = spec.Audience, MinAge = 18, MaxAge = 35, Requirements = spec.Requirements,
            Consent = "I agree to attend my selected sessions, submit my own work, and allow the Institution to record my attendance and assessments for this program.",
            Country = "Jordan", Coverage = spec.Coverage, DeliveryMode = spec.Delivery,
            Platform = mode == "InPerson" ? null : "Google Meet", LinkPolicy = "24h",
            OnlineDetails = mode == "InPerson" ? null : "Meeting links appear in DeepSprout 24 hours before each online session.",
            AttendanceMethod = mode == "Online" ? "Online roster recorded by the Supervisor" : "QR check-in at the venue; online roster for live sessions",
            Capacity = spec.Capacity, RegistrationOpen = spec.Opens.ToString("yyyy-MM-dd"), RegistrationClose = spec.Closes.ToString("yyyy-MM-dd"),
            OperatingMode = "structured", Components = components.ToArray(),
            Policies = new InitiativePolicies
            {
                Waitlist = true, OfferHours = 48,
                Attendance = "Attend at least 80% of sessions. Arriving more than 15 minutes late is recorded as Late.",
                Excuse = "Submit an absence excuse within 3 days, with a supporting document where possible. The Supervisor recommends and the Institution decides.",
                Makeup = "Missed sessions are recorded; catch up from the recording and the session notes.",
                Discipline = "Submitted work must be your own. Plagiarism results in rejection of the assignment.",
                Completion = spec.Completion,
                Privacy = "Grades, feedback and attendance are visible only to you, your Coach, the Supervisors and the Institution."
            }
        };
        var starts = draft.Boundary(draft.Start)!.Value;
        var ends = draft.Boundary(draft.End, endOfDay: true)!.Value;
        var terms = await Save(new InitiativeRevision
        {
            InitiativeId = row.Id, RevisionNo = 1, ChangeKind = "Publish", Title = spec.Title, Summary = spec.Summary, TopicCode = spec.Topic,
            OperatingMode = "Structured", ParticipationMode = mode, AudienceCode = spec.Audience, CoverageCode = spec.Coverage,
            Capacity = (short)spec.Capacity, WaitlistEnabled = true, OfferHoldHours = 48,
            ApplicationOpensAtUtc = draft.Boundary(draft.RegistrationOpen), ApplicationClosesAtUtc = draft.Boundary(draft.RegistrationClose, endOfDay: true),
            TimeZoneId = Zone, StartsAtUtc = starts, EndsAtUtc = ends, CostKind = "Free",
            ConsentNoticeVersion = "initiative-revision-1", CompletionPolicyRef = "initiative-revision-1",
            PublishedSnapshotJson = JsonSerializer.Serialize(draft with { Venue = null, Address = null, MapCenter = null }, Json),
            PublishedByPersonId = rep.Id, PublishedAtUtc = published, CreatedAtUtc = published
        });
        row.CurrentRevisionId = terms.Id;
        row.FirstPublishedAtUtc = published;
        row.Status = completed ? "Completed" : "Published";
        row.CompletedAtUtc = completed ? ends : null;
        Audit("institution.Initiative", row.Id, rep.Id, "Representative", "Published", "Draft", "Published", published);
        if (completed) Audit("institution.Initiative", row.Id, rep.Id, "Representative", "Completed", "Published", "Completed", ends.AddDays(1));
        await db.SaveChangesAsync(ct);
        return new Cohort { Row = row, Terms = terms, Rep = rep, Roster = roster };
    }

    private async Task<StaffAppointment> Appoint(Cohort cohort, string key, string role, DateOnly accepted, long? experience = null)
    {
        var person = P(key);
        var at = At(accepted, 12, 10);
        var appointment = await Save(new StaffAppointment
        {
            PublicId = Guid.NewGuid(), InitiativeId = experience is null ? cohort.Row.Id : null, ExperienceId = experience,
            PersonId = person.Id, Role = role, Status = "Active", NormalizedEmail = person.NormalizedEmail,
            TokenHash = SHA256.HashData(RandomNumberGenerator.GetBytes(32)), InvitedByPersonId = cohort.Rep.Id,
            InvitedAtUtc = at.AddDays(-2), ExpiresAtUtc = at.AddDays(5), AcceptedAtUtc = at, CreatedAtUtc = at.AddDays(-2),
            CanManageCohorts = experience is not null
        });
        Audit("org.StaffAppointment", appointment.Id, cohort.Rep.Id, "Representative", "Invited", null, "Pending", at.AddDays(-2));
        Audit("org.StaffAppointment", appointment.Id, person.Id, role, "Accepted", "Pending", "Active", at);
        Notify(person.Id, "org.StaffAppointment", appointment.Id, "AppointmentAccepted", at, read: true);
        return appointment;
    }

    private async Task Staff(Cohort cohort, string coach, string supervisor, DateOnly accepted, string groupName, string purpose)
    {
        cohort.Coach = await Appoint(cohort, coach, "Coach", accepted);
        cohort.Supervisor = await Appoint(cohort, supervisor, "Supervisor", accepted);
        cohort.SupervisorPerson = P(supervisor);
        var at = At(accepted, 14);
        cohort.Group = await Save(new OperationalGroup
        {
            PublicId = Guid.NewGuid(), InitiativeId = cohort.Row.Id, Name = groupName, Status = cohort.Row.Status == "Completed" ? "Archived" : "Open",
            Capacity = (short)Math.Max(12, cohort.Roster.Length + 2), CoachPersonId = P(coach).Id, CoachStaffAppointmentId = cohort.Coach.Id,
            CoachAssignedAtUtc = at, Purpose = purpose, Description = $"Coached by {P(coach).DisplayName}.", CreatedAtUtc = at
        });
        Audit(InitiativeGroupRecords.GroupResource, cohort.Group.Id, cohort.Rep.Id, "Representative", "GroupCreated", null, "Open", at);
    }

    // Applies, accepts and places a student in the cohort's group.
    private async Task<InitiativeApplication> Admit(Cohort cohort, string key, DateOnly applied, DateOnly accepted, string? mode,
        bool completed = false, string? acceptedBy = null)
    {
        var person = P(key);
        var submittedAt = At(applied, 20, random.Next(0, 59));
        var acceptedAt = At(accepted, 11, random.Next(0, 59));
        var application = await Save(new InitiativeApplication
        {
            PublicId = Guid.NewGuid(), InitiativeId = cohort.Row.Id, PersonId = person.Id, AttemptNo = 1, TermsRevisionId = cohort.Terms.Id,
            ParticipationMode = mode, Status = completed ? "Completed" : "Accepted", SubmittedAtUtc = submittedAt, ConsentAtUtc = submittedAt,
            WithdrawalCutoffAtUtc = cohort.Terms.StartsAtUtc.AddDays(-5), AcceptedAtUtc = acceptedAt,
            EndedAtUtc = completed ? cohort.Terms.EndsAtUtc : null, EndReason = completed ? "Completed" : null, CreatedAtUtc = submittedAt
        });
        var decider = acceptedBy is null ? cohort.Rep.Id : P(acceptedBy).Id;
        Audit(ApplicationKind, application.Id, person.Id, "Student", "Applied", null, "Pending", submittedAt);
        Audit(ApplicationKind, application.Id, decider, acceptedBy is null ? "Representative" : "Supervisor", "Accepted", "Pending", "Accepted", acceptedAt);
        Notify(person.Id, ApplicationKind, application.Id, "initiative.application.decision", acceptedAt, read: true, status: "Accepted");
        var placedAt = acceptedAt.AddHours(2);
        var placement = await Save(new GroupMembership
        {
            GroupId = cohort.Group.Id, ApplicationId = application.Id, PersonId = person.Id, Status = completed ? "Ended" : "Active",
            StartedAtUtc = placedAt, EndedAtUtc = completed ? cohort.Terms.EndsAtUtc : null, EndReason = completed ? "Completed" : null,
            InvitedByPersonId = cohort.Rep.Id, CreatedAtUtc = placedAt
        });
        Audit(InitiativeGroupRecords.GroupResource, cohort.Group.Id, cohort.Rep.Id, "Representative", "StudentPlaced", null, "Active",
            placedAt, new { personId = person.Id, applicationId = application.PublicId });
        cohort.Applications[key] = application;
        cohort.Placements[key] = placement;
        return application;
    }

    // ───────────────────────────── Sessions and attendance ─────────────────────────────

    private sealed record SessionSpec(DateOnly Day, int Start, int End, string Title, string Mode, string? Venue = null, string? Description = null);

    // Every session is hosted by the cohort's Coach; its Supervisor is on attendance duty.
    private async Task Sessions(Cohort cohort, IEnumerable<SessionSpec> specs)
    {
        var host = cohort.Coach;
        foreach (var spec in specs.OrderBy(item => item.Day).ThenBy(item => item.Start))
        {
            var starts = At(spec.Day, spec.Start);
            var ends = At(spec.Day, spec.End);
            var past = ends <= now;
            var online = spec.Mode != "InPerson";
            var session = await Save(new Session
            {
                PublicId = Guid.NewGuid(), InitiativeId = cohort.Row.Id, Purpose = "Session", Title = spec.Title, Mode = spec.Mode,
                Status = past ? "Completed" : "Published", TimeZoneId = Zone, StartsAtUtc = starts, EndsAtUtc = ends,
                AttendanceRequired = true, OnlineCapacity = online ? 40 : null, InPersonCapacity = spec.Mode != "Online" ? 30 : null,
                Venue = spec.Mode != "Online" ? spec.Venue : null,
                LocationJson = spec.Mode != "Online" ? JsonSerializer.Serialize(new InitiativeSessions.Location(
                    cohort.Row.InstitutionId == nebras.Id ? "Amman" : "Ajloun", spec.Venue, cohort.Row.InstitutionId == nebras.Id ? "AI Lab, 2nd floor" : "Workshop hall",
                    cohort.Row.InstitutionId == nebras.Id ? 31.9539 : 32.3326, cohort.Row.InstitutionId == nebras.Id ? 35.8569 : 35.7517,
                    "Check in with the QR pass at reception 15 minutes before the start."), InitiativeWork.Json) : null,
                ProtectedLinkRef = online ? MeetLink() : null, CheckInBeforeMinutes = 30, CheckInAfterMinutes = 30,
                Description = spec.Description, HostPersonId = host.PersonId, HostStaffAppointmentId = host.Id,
                PublishWithInitiative = true, CreatedAtUtc = cohort.Terms.PublishedAtUtc
            });
            await Save(new SessionDuty { SessionId = session.Id, StaffAppointmentId = cohort.Supervisor.Id, Status = "Active",
                AssignedByPersonId = cohort.Rep.Id, AssignedAtUtc = cohort.Terms.PublishedAtUtc.AddHours(1), CreatedAtUtc = cohort.Terms.PublishedAtUtc.AddHours(1) });
            cohort.Sessions.Add(session);
        }
    }

    private string MeetLink()
    {
        string Part(int length) => new(Enumerable.Range(0, length).Select(_ => (char)('a' + random.Next(26))).ToArray());
        return $"https://meet.google.com/{Part(3)}-{Part(4)}-{Part(3)}";
    }

    // Registers the current roster and records attendance for sessions that have ended.
    private async Task Attendance(Cohort cohort, Func<string, Session, bool> enrolled, Func<string, Session, string?>? forced = null)
    {
        var supervisor = cohort.SupervisorPerson;
        foreach (var session in cohort.Sessions)
        {
            foreach (var key in cohort.Roster.Where(item => enrolled(item, session)))
            {
                var mode = session.Mode == "Hybrid" ? "InPerson" : session.Mode;
                var applied = cohort.Applications[key];
                var registeredAt = new[] { session.StartsAtUtc.AddDays(-random.Next(1, 6)), applied.AcceptedAtUtc!.Value.AddHours(3) }.Max();
                var registration = await Save(new SessionRegistration { PublicId = Guid.NewGuid(), SessionId = session.Id, PersonId = P(key).Id,
                    Mode = mode, Status = "Confirmed", RegisteredAtUtc = registeredAt, CreatedAtUtc = registeredAt });
                if (session.EndsAtUtc > now) continue;
                var status = forced?.Invoke(key, session) ?? Presence(key, session);
                var recordedAt = status == "Absent" ? session.EndsAtUtc.AddMinutes(20) : session.StartsAtUtc.AddMinutes(status == "Late" ? 24 : random.Next(-12, 6));
                var method = mode == "Online" ? "OnlineRoster" : random.NextDouble() < .82 ? "QrScan" : "BookingCode";
                var entry = await Save(new Attendance
                {
                    SessionId = session.Id, PersonId = P(key).Id, RegistrationId = registration.Id, Status = status,
                    Method = status == "Absent" ? "ManualException" : method,
                    MethodReason = status == "Absent" ? "Not present at the end of the check-in window." : null,
                    RecordedByPersonId = supervisor.Id, RecordedAtUtc = recordedAt, CreatedAtUtc = recordedAt
                });
                if (status == "Absent") cohort.Absences.Add((key, entry));
                Audit(AttendanceQrService.Resource, entry.Id, supervisor.Id, "Supervisor", "AttendanceRecorded", null, status, recordedAt,
                    new { sessionId = session.PublicId, registrationId = registration.PublicId, method = entry.Method });
                if (session.EndsAtUtc > now.AddDays(-10))
                    Notify(P(key).Id, AttendanceQrService.Resource, entry.Id, "AttendanceRecorded", recordedAt, read: session.EndsAtUtc < now.AddDays(-3));
            }
        }
        await db.SaveChangesAsync(ct);
    }

    private string Presence(string key, Session session)
    {
        var (_, absent, late) = Learners[key];
        // The inactive student drifted away after the first month of the current cohort.
        if (key == "tariq" && session.StartsAtUtc > At(Day(2026, 11, 8), 0)) absent = .7;
        var roll = random.NextDouble();
        return roll < absent ? "Absent" : roll < absent + late ? "Late" : "Present";
    }

    // Excuses for recorded absences, at every stage of the workflow.
    private async Task Excuses(Cohort cohort, (string Key, string Status, string Reason, string? Document, string? Note, string? Decision)[] plans)
    {
        var supervisor = cohort.SupervisorPerson;
        var excused = new HashSet<long>();
        foreach (var plan in plans)
        {
            var person = P(plan.Key);
            // Pending excuses use the most recent absence; decided ones an earlier absence when there is one.
            var absences = cohort.Absences.Where(item => item.Key == plan.Key && !excused.Contains(item.Entry.Id))
                .OrderByDescending(item => item.Entry.RecordedAtUtc).Select(item => item.Entry).ToList();
            var entry = plan.Status == "Submitted" ? absences.FirstOrDefault() : absences.Skip(1).FirstOrDefault() ?? absences.FirstOrDefault();
            if (entry is null) continue;
            excused.Add(entry.Id);
            var created = entry.RecordedAtUtc.AddHours(random.Next(14, 40));
            if (created > now) created = now.AddHours(-2);
            long? fileId = null;
            if (plan.Document is { } document)
            {
                var file = document.EndsWith(".png") ? Asset(document, "medical-note.png") :
                    new SeedFile(document, "application/pdf", Pdf(plan.Key == "ali" ? "University of Jordan - Examination Schedule Confirmation" :
                        plan.Key == "kareem" ? "Royal Jordanian - Travel Itinerary" : "Medical Attendance Note",
                        $"Issued for {person.DisplayName}", [("Details", plan.Reason)]));
                fileId = (await Store(file, person.Id, created, AssignmentFiles.ExcusePurpose)).File.Id;
            }
            var excuse = await Save(new AbsenceExcuse
            {
                PublicId = Guid.NewGuid(), AttendanceId = entry.Id, PersonId = person.Id, Reason = plan.Reason, FileId = fileId,
                Status = "Submitted", CreatedAtUtc = created
            });
            Audit("session.AbsenceExcuse", excuse.Id, person.Id, "Participant", "ExcuseSubmitted", null, "Submitted", created);
            if (plan.Status == "Submitted") continue;
            var recommendedAt = created.AddHours(random.Next(6, 30));
            if (recommendedAt > now) recommendedAt = now.AddHours(-1);
            excuse.Status = "Recommended";
            excuse.Recommendation = plan.Status is "Rejected" or "RecommendReject" ? "Reject" : "Accept";
            excuse.RecommendationNote = plan.Note;
            excuse.RecommendedByPersonId = supervisor.Id;
            excuse.RecommendedAtUtc = recommendedAt;
            Audit("session.AbsenceExcuse", excuse.Id, supervisor.Id, "Supervisor", "ExcuseRecommended", "Submitted", "Recommended", recommendedAt,
                reason: plan.Note);
            Notify(person.Id, "session.AbsenceExcuse", excuse.Id, "ExcuseRecommended", recommendedAt, read: true);
            if (plan.Status is "Recommended" or "RecommendReject") continue;
            var decidedAt = recommendedAt.AddHours(random.Next(4, 26));
            if (decidedAt > now) decidedAt = now.AddMinutes(-30);
            excuse.Status = plan.Status;
            excuse.DecidedByPersonId = cohort.Rep.Id;
            excuse.DecisionReason = plan.Decision;
            excuse.DecidedAtUtc = decidedAt;
            Audit("session.AbsenceExcuse", excuse.Id, cohort.Rep.Id, "Representative", "ExcuseDecided", "Recommended", plan.Status, decidedAt,
                reason: plan.Decision);
            Notify(person.Id, "session.AbsenceExcuse", excuse.Id, "ExcuseDecided", decidedAt, read: decidedAt < now.AddDays(-2));
        }
        await db.SaveChangesAsync(ct);
    }

    // ───────────────────────────── Assignments, submissions and reviews ─────────────────────────────

    private async Task Assignments(Cohort cohort, string coachKey, TaskPlan[] plans, string[] order)
    {
        var coach = P(coachKey);
        foreach (var plan in plans)
        {
            var publishedAt = At(plan.Published, 10, 15);
            var due = At(plan.Due, 23, 59);
            var assessment = new AssignmentAssessment(plan.Objectives, plan.Deliverables,
                plan.Practice is null && plan.Rubric.Length > 0 ? plan.Rubric.Sum(item => item.Points) : null,
                plan.Practice is null && plan.Rubric.Length > 0 ? plan.Rubric.Select((item, index) =>
                    new RubricCriterion($"criterion-{index + 1}", item.Title, item.Description, item.Points)).ToArray() : null);
            var resources = new List<AssignmentFile>();
            foreach (var name in plan.Resources)
                resources.Add((await Store(Resource(name, plan), coach.Id, publishedAt, AssignmentFiles.ResourcePurpose)).Reference);
            var options = plan.Practice is not null ? null : new SubmissionOptions(plan.Methods,
                DeliveryInstructions: plan.Methods.Contains("Physical") ? "Hand in the signed, printed copy in a sealed envelope marked with your name." : null,
                DeliveryLocation: plan.Methods.Contains("Physical") ? "Green Horizons Field Centre office, Ajloun (Sun–Thu, 9:00–15:00)" : null,
                DeliveryRecipient: plan.Methods.Contains("Physical") ? "Dr. Ibrahim Al-Sharif" : null);
            var task = await Save(new Assignment
            {
                PublicId = Guid.NewGuid(), GroupId = cohort.Group.Id, AuthorPersonId = coach.Id, Status = cohort.Row.Status == "Completed" ? "Closed" : "Published",
                Title = plan.Title, Instructions = plan.Instructions, ReviewMode = "CoachReview", IsRequired = true, AllowLate = true,
                RevisionNo = 1, StartsAtUtc = publishedAt, DueAtUtc = due, CreatedAtUtc = publishedAt,
                PracticeVersionId = plan.Practice is null ? null : drillVersion!.Id,
                SubmissionOptionsJson = options is null ? null : JsonSerializer.Serialize(options, Json),
                AssessmentJson = JsonSerializer.Serialize(assessment with { Resources = resources.Count > 0 ? resources.ToArray() : null }, Json)
            });
            cohort.Tasks.Add(task);
            Audit(InitiativeWork.AssignmentResource, task.Id, coach.Id, "Coach", "AssignmentPublished", null, "Published", publishedAt,
                new { task.RevisionNo });
            for (var i = 0; i < order.Length; i++)
            {
                var outcome = plan.Pattern[i];
                if (outcome == '-') continue;
                var key = order[i];
                cohort.Outcomes[$"{plan.Key}:{key}"] = outcome.ToString();
                await Work(cohort, plan, task, assessment, coach, key, outcome, i, publishedAt, due);
            }
        }
    }

    private async Task Work(Cohort cohort, TaskPlan plan, Assignment task, AssignmentAssessment assessment, Person coach,
        string key, char outcome, int index, DateTime publishedAt, DateTime due)
    {
        var person = P(key);
        var recipient = await Save(new AssignmentRecipient
        {
            AssignmentId = task.Id, PersonId = person.Id, Status = "Assigned", AssignedRevisionNo = 1,
            AssignedAtUtc = publishedAt, CreatedAtUtc = publishedAt
        });
        Notify(person.Id, InitiativeWork.RecipientResource, recipient.Id, "AssignmentPublished", publishedAt, read: publishedAt < now.AddDays(-4));
        if (outcome is 'O' or 'E')
        {
            recipient.Status = outcome == 'E' ? "Expired" : "Assigned";
            if (outcome == 'O' && due > now && due < now.AddDays(4))
                Notify(person.Id, InitiativeWork.RecipientResource, recipient.Id, "AssignmentDueSoon", due.AddDays(-2) < now ? due.AddDays(-2) : now.AddHours(-1), read: false);
            await db.SaveChangesAsync(ct);
            return;
        }
        var started = publishedAt.AddHours(random.Next(10, 60));
        if (started > now) started = now.AddHours(-3);
        Audit(InitiativeWork.RecipientResource, recipient.Id, person.Id, "Student", "WorkStarted", "Assigned", "InProgress", started);
        if (outcome == 'P')
        {
            recipient.Status = "InProgress";
            await db.SaveChangesAsync(ct);
            return;
        }

        var span = Math.Max(1, (int)(due - publishedAt).TotalHours);
        var firstAt = outcome == 'L' ? due.AddHours(random.Next(8, 30)) : publishedAt.AddHours(span * (0.55 + random.NextDouble() * 0.4));
        if (firstAt > now) firstAt = now.AddHours(-random.Next(2, 20));
        if (firstAt < started) firstAt = started.AddHours(2);
        var attempt = await Submit(plan, recipient, key, 1, firstAt, index);
        if (outcome is 'S' or 'L')
        {
            recipient.Status = "Submitted";
            await db.SaveChangesAsync(ct);
            return;
        }

        var reviewAt = ReviewTime(firstAt);
        var skill = Learners[key].Skill;
        if (outcome == 'A')
        {
            await Review(plan, assessment, attempt, coach, "Approved", Grade(skill, 0), reviewAt, index, Bank(plan, skill));
            recipient.Status = "Approved";
        }
        else if (outcome == 'X')
        {
            await Review(plan, assessment, attempt, coach, "Rejected", 20 + (decimal)Math.Round(random.NextDouble() * 20 * 2) / 2,
                reviewAt, index, plan.Rejected);
            recipient.Status = "Rejected";
        }
        else
        {
            await Review(plan, assessment, attempt, coach, "NeedsRevision", null, reviewAt, index, plan.Revision);
            recipient.Status = "NeedsRevision";
            if (outcome is 'R' or 'Q')
            {
                var secondAt = reviewAt.AddHours(random.Next(20, 70));
                if (secondAt > now) secondAt = now.AddHours(-random.Next(1, 6));
                var second = await Submit(plan, recipient, key, 2, secondAt, index);
                recipient.Status = "Submitted";
                if (outcome == 'R')
                {
                    var finalAt = ReviewTime(secondAt);
                    await Review(plan, assessment, second, coach, "Approved", Grade(skill, -4), finalAt, index, plan.Improved);
                    recipient.Status = "Approved";
                }
            }
        }
        await db.SaveChangesAsync(ct);
    }

    private DateTime ReviewTime(DateTime submitted)
    {
        var at = submitted.AddHours(random.Next(18, 60));
        if (at > now) at = submitted.AddMinutes((now - submitted).TotalMinutes * 0.6);
        return at;
    }

    private string[] Bank(TaskPlan plan, double skill) => skill >= .86 && plan.Excellent.Length > 0 ? plan.Excellent :
        plan.Good.Length > 0 ? plan.Good : plan.Excellent;

    private decimal Grade(double skill, int adjust)
    {
        var raw = 52 + skill * 46 + adjust + (random.NextDouble() * 6 - 3);
        return Math.Clamp(Math.Round((decimal)raw * 2, MidpointRounding.AwayFromZero) / 2, 50, 100);
    }

    private async Task<SubmissionAttempt> Submit(TaskPlan plan, AssignmentRecipient recipient, string key, int number, DateTime at, int index)
    {
        var person = P(key);
        recipient.LastAttemptNo = number;
        if (plan.Practice is not null)
        {
            var exercise = PracticeExercise.Read(drillVersion!.ContentJson)!;
            var correct = Math.Clamp((int)Math.Round(Learners[key].Skill * exercise.Key.Length + random.NextDouble() - .3), 2, exercise.Key.Length);
            var practice = await Save(new PracticeAttempt
            {
                PublicId = Guid.NewGuid(), PersonId = person.Id, PracticeVersionId = drillVersion.Id, Source = "Assignment",
                Status = "Completed", Valid = true, ScoreValue = Math.Round(correct / (decimal)exercise.Key.Length, 4),
                OutcomeCode = correct / (decimal)exercise.Key.Length >= PracticeCatalog.PassingScore ? PracticeCatalog.Reward : PracticeCatalog.BelowThreshold,
                Title = exercise.Title, StartedAtUtc = at.AddMinutes(-9), EndedAtUtc = at.AddMinutes(-1), CreatedAtUtc = at.AddMinutes(-9)
            });
            db.Add(PersonalRecords.Audit(person.Id, nameof(PracticeAttempt), practice.Id, "PracticeAnswersSubmitted",
                new { answers = Answers(exercise, correct), mode = "standard", observed = false }, at.AddMinutes(-1)));
            var linked = await Save(new SubmissionAttempt { RecipientId = recipient.Id, AttemptNo = number, PracticeAttemptId = practice.Id,
                SubmissionMethod = "Written", Body = "Completed the scored evidence-evaluation practice.", SubmittedAtUtc = at, CreatedAtUtc = at });
            Audit(InitiativeWork.RecipientResource, recipient.Id, person.Id, "Student", "WorkSubmitted", "InProgress", "Submitted", at,
                new { LastAttemptNo = number, AssignedRevisionNo = 1, method = "Written" });
            return linked;
        }

        var studentFiles = plan.Methods.Contains("File") ? StudentFiles(plan.Key, key, number) : [];
        var method = key is "majd" or "qais" && plan.Methods.Contains("Physical") ? "Physical" :
            studentFiles.Count > 0 ? "File" : plan.Methods.Contains("Link") ? "Link" : "Written";
        var template = plan.Bodies.Length == 0 ? "Submitted for review." : plan.Bodies[(index + number) % plan.Bodies.Length];
        var link = $"https://{Slug(person.DisplayName)}.github.io/{plan.Key.ToLowerInvariant()}";
        var body = method switch
        {
            "Link" => template.Contains("{link}") ? link : link,
            "Physical" => "Signed printed copy handed in at the Field Centre office.",
            _ => template.Replace("{link}", link) + (number > 1 ? "\n\nRevised version: I addressed every point in the feedback; the changes are listed at the top of the report." : "")
        };
        var references = new List<AssignmentFile>();
        long? first = null;
        if (method == "File")
            foreach (var file in studentFiles)
            {
                var (row, reference) = await Store(file, person.Id, at, AssignmentFiles.Purpose);
                first ??= row.Id;
                references.Add(reference);
            }
        var attempt = await Save(new SubmissionAttempt
        {
            RecipientId = recipient.Id, AttemptNo = number, Body = method == "Link" ? link : body, FileId = first, SubmissionMethod = method,
            AttachmentsJson = references.Count == 0 ? null : JsonSerializer.Serialize(references.Select(item =>
                new InitiativeWork.Attachment(item.Id, item.Name, item.Hash)), Json),
            ReceivedByPersonId = method == "Physical" ? P("ibrahim").Id : null,
            ReceivedAtUtc = method == "Physical" ? DateTime.SpecifyKind(at.AddHours(5).AddTicks(-(at.Ticks % TimeSpan.TicksPerSecond)), DateTimeKind.Utc) : null,
            ReceiptNotes = method == "Physical" ? "Signed copy received in good condition." : null,
            SubmittedAtUtc = at, CreatedAtUtc = at
        });
        Audit(InitiativeWork.RecipientResource, recipient.Id, person.Id, "Student", "WorkSubmitted", number == 1 ? "InProgress" : "NeedsRevision",
            "Submitted", at, new { LastAttemptNo = number, AssignedRevisionNo = 1, method });
        if (method == "Physical")
        {
            Audit(InitiativeWork.RecipientResource, recipient.Id, P("ibrahim").Id, "Coach", "PhysicalReceiptConfirmed", "Submitted", "Submitted",
                attempt.ReceivedAtUtc!.Value, new { attempt.AttemptNo, attempt.Id });
            Notify(person.Id, InitiativeWork.RecipientResource, recipient.Id, "PhysicalReceiptConfirmed", attempt.ReceivedAtUtc.Value, read: true);
        }
        return attempt;
    }

    private async Task Review(TaskPlan plan, AssignmentAssessment assessment, SubmissionAttempt attempt, Person coach, string decision,
        decimal? score, DateTime at, int index, string[] bank)
    {
        var feedback = bank.Length > 0 ? bank[index % bank.Length] :
            decision == "Approved" ? "Approved. Clear, complete work that meets the brief." : "Please review the brief and resubmit.";
        RubricScore[]? scores = null;
        if (score is decimal total && assessment.Criteria is { Length: > 0 } criteria)
        {
            if (total > assessment.MaxGrade) total = assessment.MaxGrade!.Value;
            score = total;
            scores = Split(total, criteria).Select((points, i) =>
            {
                var ratio = points / criteria[i].Points;
                var source = plan.Rubric[i];
                return new RubricScore(criteria[i].Id, points, ratio >= .88m ? source.Strong : ratio < .7m ? source.Weak : null);
            }).ToArray();
        }
        else if (assessment.MaxGrade is null) score = null;
        db.Add(new ReviewDecision
        {
            AttemptId = attempt.Id, ReviewerPersonId = coach.Id, Decision = decision, Feedback = feedback, Score = score,
            RubricScoresJson = scores is null ? null : JsonSerializer.Serialize(scores, Json),
            PrivateNote = decision != "Approved" && index % 2 == 0 ? "Follow up in the next mentoring slot; check the student has the starter resources." : null,
            DecidedAtUtc = at, CreatedAtUtc = at
        });
        var recipient = await db.AssignmentRecipient.FindAsync([attempt.RecipientId], ct);
        Audit(InitiativeWork.RecipientResource, attempt.RecipientId, coach.Id, "Coach", "WorkReviewed", "Submitted", decision, at,
            new { attemptId = attempt.Id, attempt.AttemptNo, Score = score });
        Notify(recipient!.PersonId, InitiativeWork.RecipientResource, attempt.RecipientId,
            decision == "NeedsRevision" ? "AssignmentRevisionRequested" : "AssignmentReviewed", at, read: at < now.AddDays(-2));
        await db.SaveChangesAsync(ct);
    }

    // Splits a grade over rubric criteria in half points, never above a criterion's maximum.
    private decimal[] Split(decimal total, RubricCriterion[] criteria)
    {
        var max = criteria.Sum(item => item.Points);
        var parts = criteria.Select(item =>
        {
            var share = item.Points * total / max + (decimal)(random.NextDouble() * 4 - 2);
            return Math.Clamp(Math.Round(share * 2, MidpointRounding.AwayFromZero) / 2, 0, item.Points);
        }).ToArray();
        var gap = total - parts.Sum();
        for (var guard = 0; gap != 0 && guard < 400; guard++)
        {
            var i = guard % parts.Length;
            var step = gap > 0 ? 0.5m : -0.5m;
            if (parts[i] + step >= 0 && parts[i] + step <= criteria[i].Points)
            {
                parts[i] += step;
                gap -= step;
            }
        }
        return parts;
    }

    private static int[] Answers(PracticeExercise exercise, int correct) => exercise.Key.Select((answer, i) =>
        i < correct ? answer : (answer + 1) % exercise.Questions[i].Options.Length).ToArray();
}
