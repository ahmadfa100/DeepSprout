using System.Data;
using System.Net;
using System.Reflection;
using System.Security.Cryptography;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// The local graduation fixture runs only during Development startup.
internal static partial class GraduationDemoSeed
{
    private const string Domain = "deepsprout-demo.test";
    private const string Zone = "Asia/Amman";
    private const string CurrentInitiativeTitle = "Focus & Digital Balance (Demo)";
    internal const string InstitutionEmail = "institution@" + Domain;
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    internal static readonly string[] Emails = new[] { "institution", "supervisor", "coach01", "coach02" }
        .Concat(Enumerable.Range(1, 20).Select(i => $"student{i:00}")).Select(Email).ToArray();

    private static string Email(string key) => key + "@" + Domain;

    internal static bool IsDemoEmail(string? email) => Emails.Contains(email, StringComparer.OrdinalIgnoreCase);

    internal static async Task ConfigureDevelopment(WebApplication app)
    {
        if (!app.Environment.IsDevelopment()) return;

        using var scope = app.Services.CreateScope();
        var db = scope.ServiceProvider.GetRequiredService<DeepSproutV5DbContext>();
        var connection = db.Database.GetDbConnection();
        var server = connection.DataSource;
        var database = connection.Database;
        var build = typeof(GraduationDemoSeed).Assembly.GetCustomAttribute<AssemblyInformationalVersionAttribute>()?.InformationalVersion;
        var enabled = app.Configuration.GetValue("GraduationDemo:Enabled", true);
        var state = "disabled";
        if (enabled)
        {
            try
            {
                state = await Run(app, scope.ServiceProvider, db);
            }
            catch (Exception exception)
            {
                state = "failed";
                app.Logger.LogError(exception, "Graduation demo bootstrap failed.");
            }
        }

        app.Logger.LogInformation("Graduation demo state {State}. Build {Build}, PID {Pid}, environment {Environment}, SQL {Server}/{Database}.",
            state, build, Environment.ProcessId, app.Environment.EnvironmentName, server, database);

        app.Use(async (context, next) =>
        {
            if (!HttpMethods.IsGet(context.Request.Method) ||
                !context.Request.Path.Equals("/__graduation-demo/status", StringComparison.OrdinalIgnoreCase) ||
                context.Connection.RemoteIpAddress is not { } address || !IPAddress.IsLoopback(address))
            {
                await next();
                return;
            }

            var status = state;
            var count = (int?)null;
            var institutionExists = false;
            var institutionActive = false;
            var institutionLocked = false;
            var institutionVerified = false;
            if (state is "created" or "existing" or "partialOrConflictingData")
            {
                try
                {
                    var identity = context.RequestServices.GetRequiredService<UserManager<ApplicationUser>>();
                    var currentDb = context.RequestServices.GetRequiredService<DeepSproutV5DbContext>();
                    var institution = await identity.FindByEmailAsync(InstitutionEmail);
                    institutionExists = institution is not null;
                    if (institution is not null)
                    {
                        institutionActive = await currentDb.Person.AnyAsync(person => person.Id == institution.PersonId &&
                            person.Status == "Active", context.RequestAborted);
                        institutionLocked = await identity.IsLockedOutAsync(institution);
                        institutionVerified = await InstitutionAccess.VerifiedInstitutions(currentDb, institution.PersonId)
                            .AnyAsync(org => org.OfficialContactEmail == InstitutionEmail, context.RequestAborted);
                    }
                    var normalized = Emails.Select(email => identity.NormalizeEmail(email)).ToArray();
                    count = await currentDb.Users.CountAsync(user => normalized.Contains(user.NormalizedEmail), context.RequestAborted);
                }
                catch (Microsoft.Data.SqlClient.SqlException exception)
                {
                    status = "databaseQueryFailed";
                    app.Logger.LogWarning(exception, "Graduation demo status could not query SQL Server.");
                }
            }

            context.Response.Headers.CacheControl = "no-store";
            await context.Response.WriteAsJsonAsync(new
            {
                runningBuildHasGraduationDemo = true,
                build,
                processId = Environment.ProcessId,
                environment = app.Environment.EnvironmentName,
                server,
                database,
                enabled,
                seedState = state,
                status,
                institutionAccountExists = institutionExists,
                institutionAccountActive = institutionActive,
                institutionAccountLocked = institutionLocked,
                institutionVerified,
                demoAccountCount = count,
                expectedDemoAccountCount = Emails.Length
            }, cancellationToken: context.RequestAborted);
        });
    }

    private static async Task<string> Run(WebApplication app, IServiceProvider services, DeepSproutV5DbContext db)
    {
        // Only this Development-only fixture uses this disposable test password.
        // Visual Studio profile settings are optional; local environment may override it.
        var password = Environment.GetEnvironmentVariable("DEEPSPROUT_DEMO_PASSWORD") ?? "DeepSprout@Demo2026";
        if (string.IsNullOrWhiteSpace(password) || password.Length < 12)
            throw new InvalidOperationException("Set DEEPSPROUT_DEMO_PASSWORD to a strong test-only password.");

        var users = services.GetRequiredService<UserManager<ApplicationUser>>();
        var catalog = services.GetRequiredService<PracticeCatalog>();
        var ct = CancellationToken.None;
        if (!await db.Database.CanConnectAsync(ct)) return "databaseUnavailable";
        var pending = (await db.Database.GetPendingMigrationsAsync(ct)).ToArray();
        if (pending.Length > 0)
        {
            app.Logger.LogWarning("Graduation demo requires V5 migrations: {Migrations}", string.Join(", ", pending));
            return "missingMigrations";
        }
        await using var tx = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        await db.Database.ExecuteSqlRawAsync(
            "DECLARE @result int; EXEC @result = sys.sp_getapplock @Resource = N'DeepSprout.GraduationDemo', " +
            "@LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 30000; " +
            "IF @result < 0 THROW 51000, 'Graduation demo startup is busy. Restart to retry.', 1;", ct);
        var now = DateTime.UtcNow;
        var today = RecoveryPlanRules.Today(now, Zone);
        var born = now.AddDays(-70);
        var started = now.AddDays(-12);
        var adminUser = await users.FindByEmailAsync("ahmad100.fa100@gmail.com");
        var admin = adminUser == null ? null : await db.Person.SingleOrDefaultAsync(p =>
            p.Id == adminUser.PersonId && p.Status == "Active" && p.PlatformRole == "Admin", ct);
        if (admin == null) return "administratorMissingOrInactive";

        var emails = Emails.Select(email => users.NormalizeEmail(email)).ToArray();
        var existing = await db.Users.Where(u => emails.Contains(u.NormalizedEmail)).ToListAsync(ct);
        var institutionIds = await db.Organization.Where(o => o.OfficialContactEmail == InstitutionEmail)
            .Select(o => o.Id).ToListAsync(ct);
        var demoPeople = await db.Person.Where(p => emails.Contains(p.NormalizedEmail)).ToListAsync(ct);
        if (institutionIds.Count == 1 && existing.Count == Emails.Length && demoPeople.Count == Emails.Length)
        {
            var institutionId = institutionIds[0];
            var representative = existing.Find(user => user.NormalizedEmail == users.NormalizeEmail(InstitutionEmail));
            var fixtureRecorded = await db.Set<AuditEvent>().AnyAsync(row => row.ResourceKind == nameof(Organization) &&
                row.ResourceId == institutionId && row.Action == "GraduationDemoSeeded", ct);
            if (!fixtureRecorded || representative is null ||
                !await InstitutionAccess.VerifiedInstitutions(db, representative.PersonId).AnyAsync(org => org.Id == institutionId, ct) ||
                existing.Any(user => !user.EmailConfirmed || !demoPeople.Exists(person => person.Id == user.PersonId &&
                    person.NormalizedEmail == user.NormalizedEmail && person.Status == "Active" && person.PlatformRole == null)))
                return "partialOrConflictingData";

            foreach (var demoUser in existing)
            {
                if (!await users.CheckPasswordAsync(demoUser, password))
                {
                    var resetToken = await users.GeneratePasswordResetTokenAsync(demoUser);
                    var reset = await users.ResetPasswordAsync(demoUser, resetToken, password);
                    if (!reset.Succeeded)
                        throw new InvalidOperationException("Could not restore a demo password" +
                            ": " + string.Join("; ", reset.Errors.Select(e => e.Code)));
                }
                if (await users.IsLockedOutAsync(demoUser))
                {
                    var unlocked = await users.SetLockoutEndDateAsync(demoUser, null);
                    if (!unlocked.Succeeded)
                        throw new InvalidOperationException("Could not unlock a demo identity.");
                }
                if (demoUser.AccessFailedCount > 0 && !(await users.ResetAccessFailedCountAsync(demoUser)).Succeeded)
                    throw new InvalidOperationException("Could not clear the demo identity's failed sign-in count.");
            }
            await SeedGardenHistory(db, catalog, institutionId, admin.Id, now, ct);
            await tx.CommitAsync(ct);
            return "existing";
        }
        if (institutionIds.Count > 0 || existing.Count > 0 || demoPeople.Count > 0)
            return "partialOrConflictingData";

        async Task<T> Save<T>(T row) where T : class
        {
            db.Add(row);
            await db.SaveChangesAsync(ct);
            return row;
        }
        async Task<Person> Account(string key, string display, bool individual)
        {
            var email = Email(key);
            var p = await Save(new Person
            {
                PublicId = Guid.NewGuid(), DisplayName = display, NormalizedEmail = email.ToUpperInvariant(),
                Status = "Active", EmailVerifiedAtUtc = born, IndividualEnabledAtUtc = individual ? born : null,
                CreatedAtUtc = born
            });
            var result = await users.CreateAsync(new ApplicationUser
            {
                UserName = email, Email = email, EmailConfirmed = true, PersonId = p.Id
            }, password);
            if (!result.Succeeded)
                throw new InvalidOperationException("Could not create " + email + ": " +
                    string.Join("; ", result.Errors.Select(e => e.Code)));
            await Save(PersonalRecords.AcceptTerms(p.Id, born));
            return p;
        }

        var rep = await Account("institution", "Lina Haddad (Demo)", false);
        var supervisor = await Account("supervisor", "Omar Nasser (Demo)", false);
        var coaches = new[] {
            await Account("coach01", "Sara Khalil (Demo)", false),
            await Account("coach02", "Yousef Saleh (Demo)", false)
        };
        var names = new[] { "Adam", "Maya", "Zaid", "Nour", "Kareem", "Salma", "Yazan", "Leen", "Rami", "Hala",
            "Amir", "Jana", "Sami", "Dalia", "Hamza", "Rana", "Faris", "Layan", "Tariq", "Reem" };
        var students = new List<Person>();
        for (var i = 0; i < names.Length; i++)
            students.Add(await Account($"student{i + 1:00}", names[i] + " (Demo)", true));

        var org = await Save(new Organization
        {
            PublicId = Guid.NewGuid(), Name = "Horizon Youth Center (Demo)", Kind = "Institution", Status = "Verified",
            CountryCode = "JO", HeadquartersCity = "Amman", OfficialContactEmail = Email("institution"),
            ProfileJson = JsonSerializer.Serialize(new { description = "Fictional graduation demonstration institution.", city = "Amman", country = "Jordan" }, Json),
            CreatedAtUtc = born
        });
        await Save(new OrganizationMember { OrganizationId = org.Id, PersonId = rep.Id, Status = "Active",
            GrantedByPersonId = admin.Id, GrantedAtUtc = born, CreatedAtUtc = born });
        await Save(new VerificationCase { PublicId = Guid.NewGuid(), OrganizationId = org.Id, ApplicantPersonId = rep.Id,
            Kind = "Institution", Status = "Approved", ClaimJson = JsonSerializer.Serialize(new { demo = true, name = org.Name }, Json),
            SubmittedAtUtc = born, DecidedByPersonId = admin.Id, DecidedAtUtc = born, DecisionReason = "Synthetic graduation fixture", CreatedAtUtc = born });

        async Task<(Initiative Row, InitiativeRevision Revision)> MakeInitiative(string title, DateTime start, DateTime end, bool historical)
        {
            var created = start.AddDays(-7);
            var row = await Save(new Initiative { PublicId = Guid.NewGuid(), InstitutionId = org.Id, Status = "Draft", CreatedAtUtc = created });
            var snapshot = new InitiativeDraft
            {
                Title = title, Topic = "Digital Wellbeing", Objective = "Build intentional digital habits through guided practice.",
                Summary = "Fictional youth initiative for graduation demonstration.", Description = "Practice, group assignments and supervised workshops.",
                Start = RecoveryPlanRules.Today(start, Zone).ToString("yyyy-MM-dd"),
                End = RecoveryPlanRules.Today(end, Zone).ToString("yyyy-MM-dd"),
                Timezone = Zone, Audience = "Young adults", MinAge = 18, MaxAge = 26, Consent = "Synthetic demo participation only.",
                Country = "Jordan", Coverage = "Amman", DeliveryMode = "In-person", Venue = "Horizon demo training room",
                Capacity = 30, OperatingMode = "structured",
                Components = [new InitiativeComponent { Type = "Structured Group Activity", Title = "Guided group work" }],
                Policies = new InitiativePolicies { Waitlist = true, OfferHours = 24, Completion = "Complete required activities and attend required sessions." }
            };
            var rev = await Save(new InitiativeRevision
            {
                InitiativeId = row.Id, RevisionNo = 1, ChangeKind = "Publish", Title = title, Summary = snapshot.Summary!,
                TopicCode = snapshot.Topic!, OperatingMode = "Structured", ParticipationMode = "InPerson", AudienceCode = snapshot.Audience!,
                CoverageCode = "Amman", Capacity = 30, WaitlistEnabled = true, OfferHoldHours = 24,
                ApplicationOpensAtUtc = created, ApplicationClosesAtUtc = historical ? start : end.AddDays(-1),
                TimeZoneId = Zone, StartsAtUtc = start, EndsAtUtc = end, CostKind = "Free",
                ConsentNoticeVersion = "initiative-revision-1", CompletionPolicyRef = "initiative-revision-1",
                PublishedSnapshotJson = JsonSerializer.Serialize(snapshot, Json), PublishedByPersonId = rep.Id, PublishedAtUtc = created, CreatedAtUtc = created
            });
            row.CurrentRevisionId = rev.Id; row.FirstPublishedAtUtc = created;
            row.Status = historical ? "Completed" : "Published";
            row.CompletedAtUtc = historical ? end : null;
            await db.SaveChangesAsync(ct);
            return (row, rev);
        }
        var (initiative, terms) = await MakeInitiative(CurrentInitiativeTitle, started, now.AddDays(16), false);
        var (previous, previousTerms) = await MakeInitiative("Digital Habits Foundations (Demo)", now.AddDays(-55), now.AddDays(-25), true);

        async Task<StaffAppointment> Appoint(Initiative target, Person person, string role, DateTime date)
        {
            return await Save(new StaffAppointment
            {
                PublicId = Guid.NewGuid(), InitiativeId = target.Id, PersonId = person.Id, Role = role, Status = "Active",
                NormalizedEmail = person.NormalizedEmail, TokenHash = RandomNumberGenerator.GetBytes(32),
                InvitedByPersonId = rep.Id, InvitedAtUtc = date.AddDays(-1), ExpiresAtUtc = date.AddDays(6),
                AcceptedAtUtc = date, CreatedAtUtc = date.AddDays(-1)
            });
        }
        var sup = await Appoint(initiative, supervisor, "Supervisor", started.AddDays(-1));
        var appointments = new[] {
            await Appoint(initiative, coaches[0], "Coach", started.AddDays(-1)),
            await Appoint(initiative, coaches[1], "Coach", started.AddDays(-1))
        };
        var groups = new OperationalGroup[2];
        for (var g = 0; g < 2; g++)
            groups[g] = await Save(new OperationalGroup
            {
                PublicId = Guid.NewGuid(), InitiativeId = initiative.Id, Name = g == 0 ? "Group A — Focus" : "Group B — Balance",
                Status = "Open", Capacity = 10, CoachPersonId = coaches[g].Id, CoachStaffAppointmentId = appointments[g].Id,
                CoachAssignedAtUtc = started, Purpose = "Guided digital wellbeing", Description = "Ten synthetic student accounts",
                CreatedAtUtc = started
            });

        async Task<InitiativeApplication> Admit(Initiative target, InitiativeRevision rev, Person student, DateTime date, bool completed)
        {
            return await Save(new InitiativeApplication
            {
                PublicId = Guid.NewGuid(), InitiativeId = target.Id, PersonId = student.Id, AttemptNo = 1, TermsRevisionId = rev.Id,
                ParticipationMode = "InPerson", Status = completed ? "Completed" : "Accepted",
                SubmittedAtUtc = date.AddHours(-2), ConsentAtUtc = date.AddHours(-2), AcceptedAtUtc = date, CreatedAtUtc = date.AddHours(-2),
                EndedAtUtc = completed ? rev.EndsAtUtc : null
            });
        }
        for (var i = 0; i < students.Count; i++)
        {
            var student = students[i];
            var application = await Admit(initiative, terms, student, started, false);
            await Save(new GroupMembership { GroupId = groups[i / 10].Id, ApplicationId = application.Id, PersonId = student.Id,
                Status = "Active", StartedAtUtc = started, CreatedAtUtc = started });
            if (i < 6)
            {
                var old = await Admit(previous, previousTerms, student, previousTerms.StartsAtUtc, true);
                await Save(new Completion { PublicId = Guid.NewGuid(), Kind = "Initiative", PersonId = student.Id, ApplicationId = old.Id,
                    Status = "Completed", EvaluatorPersonId = rep.Id, EvaluatedAtUtc = previousTerms.EndsAtUtc,
                    BasisJson = JsonSerializer.Serialize(new { demo = true, note = "Synthetic prior course history." }, Json),
                    CreatedAtUtc = previousTerms.EndsAtUtc });
            }
        }

        // Personal records use the real catalog and garden projection, not browser-local scores.
        await catalog.LockCatalog(ct);
        var exercises = (await catalog.Published(ct)).Where(e => e.Level == 1)
            .GroupBy(e => e.Type).Select(g => g.First()).ToArray();
        if (exercises.Length < 4) throw new InvalidOperationException("Required published practices are unavailable.");
        var versions = new List<(PracticeExercise Exercise, PracticeVersion Version)>();
        foreach (var e in exercises)
            versions.Add((e, await catalog.Pin(e, now, ct) ?? throw new InvalidOperationException("Cannot pin practice content.")));

        for (var i = 0; i < students.Count; i++)
        {
            var student = students[i];
            var answers = JsonSerializer.SerializeToElement(new { change = "reduce-scrolling", apps = new[] { "instagram", "youtube" },
                dailyScroll = "120-240", moments = "study-work", makeTimeFor = new[] { "walking-sports", "reading-learning" }, dailyMinutes = "10" }, Json);
            await Save(new IndividualProfile { PersonId = student.Id, OnboardingStage = "Activated", GoalCode = "reduce-scrolling",
                SetupAnswersJson = answers.GetRawText(), SetupAnswersVersion = 2, PreferredTimeZone = Zone, JourneyLevel = 1,
                JourneyStartedAtUtc = born, OnboardingCompletedAtUtc = born, CreatedAtUtc = born });
            var routine = await Save(new OfflineRoutine { PersonId = student.Id, Title = "10-minute phone-free walk",
                ScheduleRuleJson = JsonSerializer.Serialize(new { days = new[] { 0,1,2,3,4,5,6 }, minutes = 10, recurrence = "weekly" }, Json),
                IsInitialCommitment = true, Status = "Active", CreatedAtUtc = started });
            var basePlan = RecoveryPlanRules.Create(answers, 28);
            var prefs = basePlan.Preferences with { Routine = new RecoveryRoutineChoice(routine.Title, 10, [0,1,2,3,4,5,6]) };
            var plan = RecoveryPlanRules.Create(answers, 28, preferences: prefs);
            var cycleStart = today.AddDays(-2);
            var cycle = await Save(new RecoveryCycle { PublicId = Guid.NewGuid(), PersonId = student.Id, CycleNo = 1, Kind = "Standard",
                Status = "Active", PolicyVersion = RecoveryPlanRules.Policy, TimeZoneId = Zone, StartLocalDate = cycleStart,
                EndLocalDate = cycleStart.AddDays(27), ActivatedAtUtc = now.AddDays(-2), CreatedAtUtc = now.AddDays(-2) });
            var revision = await Save(new PlanRevision { CycleId = cycle.Id, RevisionNo = 1, ChangeKind = "Initial", GoalCode = prefs.Goal,
                PolicyVersion = cycle.PolicyVersion, EffectiveFromLocalDate = cycleStart, Reason = "Synthetic demonstration plan",
                PlanJson = JsonSerializer.Serialize(plan, Json), Status = "Accepted", AcceptedAtUtc = now.AddDays(-2), CreatedAtUtc = now.AddDays(-2) });
            for (var d = 0; d < 7; d++)
            {
                var date = cycleStart.AddDays(d);
                var isDone = d < 2;
                db.Add(new ScheduledAction { CycleId = cycle.Id, PersonId = student.Id, PlanRevisionId = revision.Id,
                    ActionKind = "Routine", RoutineId = routine.Id, LocalDate = date, Status = isDone ? "Completed" : "Due", CreatedAtUtc = cycle.CreatedAtUtc });
                if (d == 6)
                    db.Add(new ScheduledAction { CycleId = cycle.Id, PersonId = student.Id, PlanRevisionId = revision.Id,
                        ActionKind = "WeeklyReview", LocalDate = date, Status = "Due", CreatedAtUtc = cycle.CreatedAtUtc });
                var slot = Array.IndexOf(prefs.PracticeDays, d);
                if (slot >= 0)
                {
                    var item = versions.First(v => v.Exercise.Type == prefs.ActivityTypes[slot % prefs.ActivityTypes.Length]);
                    db.Add(new ScheduledAction { CycleId = cycle.Id, PersonId = student.Id, PlanRevisionId = revision.Id,
                        ActionKind = "Practice", PracticeVersionId = item.Version.Id, LocalDate = date, Status = d < 2 ? "Missed" : "Due",
                        CreatedAtUtc = cycle.CreatedAtUtc });
                }
            }
            // Distinct dated self-reported check-ins give bounded Garden flowers through existing rules.
            for (var d = 1; d <= 3 + i % 8; d++)
                db.Add(new RoutineCheckIn { RoutineId = routine.Id, PersonId = student.Id, LocalDate = today.AddDays(-d),
                    State = "Done", RecordedAtUtc = now.AddDays(-d), CreatedAtUtc = now.AddDays(-d) });
            await db.SaveChangesAsync(ct);
        }

        // Six actual group assignments, 60 recipients; each student has three tasks.
        var assignmentIds = new List<Guid>[2] { new(), new() };
        var statuses = new List<string>[2] { new(), new() };
        for (var g = 0; g < 2; g++)
        for (var a = 0; a < 3; a++)
        {
            var task = await Save(new Assignment { PublicId = Guid.NewGuid(), GroupId = groups[g].Id, AuthorPersonId = coaches[g].Id,
                Status = "Published", Title = new[] { "My attention diary", "A phone-free activity reflection", "Plan an intentional digital day" }[a],
                Instructions = new[] { "Describe one scrolling trigger and an alternative.", "Reflect on an offline activity and what you noticed.", "Write a realistic plan for tomorrow." }[a],
                ReviewMode = "CoachReview", IsRequired = true, AllowLate = true, RevisionNo = 1,
                StartsAtUtc = started.AddDays(a), DueAtUtc = a == 0 ? now.AddDays(-2) : now.AddDays(a + 1),
                SubmissionOptionsJson = "{\"methods\":[\"Written\"]}", CreatedAtUtc = started.AddDays(a) });
            assignmentIds[g].Add(task.PublicId);
            for (var j = 0; j < 10; j++)
            {
                var status = a == 0 ? (j < 6 ? "Approved" : j < 8 ? "Submitted" : "NeedsRevision")
                    : a == 1 ? (j < 3 ? "Approved" : j < 6 ? "Submitted" : "InProgress") : "Assigned";
                statuses[g].Add(status);
                var submitted = status is "Approved" or "Submitted" or "NeedsRevision";
                var recipient = await Save(new AssignmentRecipient { AssignmentId = task.Id, PersonId = students[g * 10 + j].Id,
                    Status = status, LastAttemptNo = submitted ? 1 : 0, AssignedRevisionNo = 1, AssignedAtUtc = task.CreatedAtUtc, CreatedAtUtc = task.CreatedAtUtc });
                if (!submitted) continue;
                var submission = await Save(new SubmissionAttempt { RecipientId = recipient.Id, AttemptNo = 1,
                    Body = "Demo reflection: I noticed unplanned scrolling and chose a short walk instead.",
                    SubmissionMethod = "Written", SubmittedAtUtc = now.AddDays(-4 + a), CreatedAtUtc = now.AddDays(-4 + a) });
                if (status != "Submitted")
                    await Save(new ReviewDecision { AttemptId = submission.Id, ReviewerPersonId = coaches[g].Id, Decision = status,
                        Feedback = status == "Approved" ? "Clear example and realistic next step." : "Please include a specific time and action.",
                        DecidedAtUtc = now.AddDays(-3 + a), CreatedAtUtc = now.AddDays(-3 + a) });
            }
        }

        // Use Amman dates for the same-day workshop, including when setup runs near midnight.
        var sessionTitles = new[] { "Understanding scrolling triggers", "Focus reset workshop", "Building better digital habits" };
        var amman = TimeZoneInfo.FindSystemTimeZoneById(Zone);
        var lastSlotToday = TimeZoneInfo.ConvertTimeToUtc(today.ToDateTime(new TimeOnly(23, 45)), amman);
        var tomorrowWorkshop = TimeZoneInfo.ConvertTimeToUtc(today.AddDays(1).ToDateTime(new TimeOnly(16, 0)), amman);
        var sameDayWorkshop = now.AddHours(2) < lastSlotToday ? now.AddHours(2) : lastSlotToday;
        var times = new[] { now.AddDays(-3), sameDayWorkshop, tomorrowWorkshop };
        for (var s = 0; s < times.Length; s++)
        {
            var session = await Save(new Session { PublicId = Guid.NewGuid(), InitiativeId = initiative.Id, Purpose = "Session",
                Title = sessionTitles[s], Description = "Synthetic demo workshop; no real attendance expected.", Mode = "InPerson",
                Status = s == 0 ? "Completed" : "Published", TimeZoneId = Zone, StartsAtUtc = times[s], EndsAtUtc = times[s].AddHours(1),
                AttendanceRequired = true, InPersonCapacity = 25, Venue = "Horizon demo training room",
                CheckInBeforeMinutes = 30, CheckInAfterMinutes = 30, HostPersonId = coaches[s % 2].Id,
                HostStaffAppointmentId = appointments[s % 2].Id, CreatedAtUtc = started });
            await Save(new SessionDuty { SessionId = session.Id, StaffAppointmentId = sup.Id, Status = "Active",
                AssignedByPersonId = rep.Id, AssignedAtUtc = started, CreatedAtUtc = started });
            for (var i = 0; i < students.Count; i++)
            {
                var reg = await Save(new SessionRegistration { PublicId = Guid.NewGuid(), SessionId = session.Id, PersonId = students[i].Id,
                    Mode = "InPerson", Status = "Confirmed", RegisteredAtUtc = started.AddDays(1), CreatedAtUtc = started.AddDays(1) });
                if (s == 0)
                    await Save(new Attendance { SessionId = session.Id, PersonId = students[i].Id, RegistrationId = reg.Id,
                        Status = i < 16 ? "Present" : i < 18 ? "Late" : "Absent", Method = "Manual", MethodReason = "Synthetic demo roster",
                        RecordedByPersonId = supervisor.Id, RecordedAtUtc = times[s].AddMinutes(20), CreatedAtUtc = times[s].AddMinutes(20) });
            }
        }

        // Reports contain counts derived from the exact recipient states created above.
        object Metrics(IEnumerable<string> values, int count)
        {
            var v = values.ToArray();
            return new { assignments = count, assignedTasks = v.Length,
                submittedTasks = v.Count(x => x is "Approved" or "Submitted" or "NeedsRevision"),
                approvedTasks = v.Count(x => x == "Approved"), pendingReviews = v.Count(x => x == "Submitted"),
                needsRevision = v.Count(x => x == "NeedsRevision"), rejected = 0,
                overdue = v.Count(x => x == "NeedsRevision"), cancelled = 0, physicalReceipts = 0, awaitingReceipt = 0 };
        }
        var supervisorReport = await Save(new OperationalReport { PublicId = Guid.NewGuid(), Kind = "InitiativeSupervisor",
            InitiativeId = initiative.Id, AuthorPersonId = supervisor.Id, PeriodStartDate = today.AddDays(-12), PeriodEndDate = today,
            Status = "Submitted", SubmittedAtUtc = now, CreatedAtUtc = now,
            BodyJson = JsonSerializer.Serialize(new { observations = "Both groups are active; attendance and task reviews are recorded.", issues = "Four revisions and two absences need follow-up.", recommendations = "Review submissions and prepare today's workshops." }, Json),
            MetricsSnapshotJson = JsonSerializer.Serialize(new { metrics = Metrics(statuses.SelectMany(x => x), 6),
                assignmentIds = assignmentIds.SelectMany(x => x), asOfUtc = now,
                participation = new { confirmedSessionRegistrations = 60, present = 16, late = 2, absent = 2, acceptedExcuses = 0, outdoorBookings = 0, outdoorAttendees = 0, outdoorCompletions = 0 } }, Json) });
        for (var g = 0; g < 2; g++)
            await Save(new OperationalReport { PublicId = Guid.NewGuid(), Kind = "Coach", GroupId = groups[g].Id, InitiativeId = initiative.Id,
                AuthorPersonId = coaches[g].Id, PeriodStartDate = today.AddDays(-12), PeriodEndDate = today,
                Status = "Submitted", SubmittedAtUtc = now, CreatedAtUtc = now, IncludedInReportId = supervisorReport.Id,
                ReviewedByPersonId = supervisor.Id, ReviewedAtUtc = now,
                BodyJson = JsonSerializer.Serialize(new { observations = "Students submitted varied reflections.", issues = "Pending reviews and revisions.", recommendations = "Give actionable feedback." }, Json),
                MetricsSnapshotJson = JsonSerializer.Serialize(new { metrics = Metrics(statuses[g], 3), assignmentIds = assignmentIds[g], asOfUtc = now }, Json) });
        db.Add(PersonalRecords.Audit(admin.Id, nameof(Organization), org.Id, "GraduationDemoSeeded",
            new { demo = true, accounts = 24, groups = 2, students = 20 }, now));
        await db.SaveChangesAsync(ct);
        await SeedGardenHistory(db, catalog, org.Id, admin.Id, DateTime.UtcNow, ct);
        // Verify all new logins before committing the fixture.
        foreach (var email in Emails)
        {
            var fixtureUser = await users.FindByEmailAsync(email);
            if (fixtureUser is null || !await users.CheckPasswordAsync(fixtureUser, password))
                throw new InvalidOperationException("A generated login did not pass Identity password verification.");
        }
        await tx.CommitAsync(ct);
        return "created";
    }
}
