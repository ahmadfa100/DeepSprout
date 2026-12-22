using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;

namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    private static readonly string[] RewardCodes = [PracticeCatalog.Reward, "DepthScoredReward", "PracticeTranscriptReward"];

    private sealed record Done(long Id, string Code, string Type, short Level, DateOnly Date, string Outcome, decimal Score);

    // Personal workspaces: Quick Setup, recovery cycles with scheduled practice and routines, practice attempts,
    // level choices and weekly reviews. The Garden, Insights and History pages derive everything from these rows.
    private async Task SeedPersonalJourneys()
    {
        foreach (var (key, journey) in Journeys) await SeedJourney(key, journey);
    }

    private async Task SeedJourney(string key, Journey plan)
    {
        var person = P(key);
        var start = Day(plan.Start.Year, plan.Start.Month, plan.Start.Day);
        DateOnly? stop = plan.Stop is { } s ? Day(s.Year, s.Month, s.Day) : null;
        var today = Today;
        var minutes = int.Parse(plan.Minutes);
        var apps = new[] { "instagram", "tiktok", "youtube", "facebook" };
        var answers = JsonSerializer.SerializeToElement(new
        {
            change = plan.Goal, apps = new[] { apps[key.Length % 4], apps[(key.Length + 2) % 4] },
            dailyScroll = new[] { "60-120", "120-240", "240-360" }[key.Length % 3], moments = new[] { "before-bed", "study-work", "bored" }[key[0] % 3],
            makeTimeFor = plan.Interests, dailyMinutes = plan.Minutes
        }, Json);
        var setupAt = At(start, 20, 15);
        await Save(new IndividualProfile
        {
            PersonId = person.Id, OnboardingStage = "Activated", GoalCode = plan.Goal, SetupAnswersJson = answers.GetRawText(), SetupAnswersVersion = 2,
            PreferredTimeZone = Zone, JourneyLevel = 1, JourneyStartedAtUtc = setupAt, OnboardingCompletedAtUtc = setupAt.AddMinutes(9), CreatedAtUtc = setupAt
        });
        var routineTitle = plan.Interests[0] switch
        {
            "walking-sports" => $"A {minutes}-minute walk or some movement",
            "reading-learning" => $"{minutes} minutes of reading on paper",
            "drawing-creativity" => $"{minutes} minutes of drawing or making",
            "friends-family" => $"{minutes} phone-free minutes with someone",
            _ => $"{minutes} minutes on a hobby you enjoy"
        };
        var days = new[] { 0, 1, 2, 3, 4, 5, 6 };
        var routine = await Save(new OfflineRoutine
        {
            PersonId = person.Id, Title = routineTitle, Hint = "Phone in another room until it is done.",
            ScheduleRuleJson = JsonSerializer.Serialize(new { days, minutes, recurrence = "weekly" }, Json),
            IsInitialCommitment = true, Status = "Active", CreatedAtUtc = setupAt.AddMinutes(10)
        });
        var preferences = new RecoveryPreferences(plan.Goal, minutes, plan.Types, plan.Days, new RecoveryRoutineChoice(routineTitle, minutes, days));
        var document = RecoveryPlanRules.Create(answers, RecoveryPlanRules.CycleDays, preferences: preferences);

        var history = new List<Done>();
        var levels = plan.Types.ToDictionary(type => type, _ => (short)1);
        var afterAttempt = plan.Types.ToDictionary(type => type, _ => 0L);
        var rotation = 0;
        var skill = Learners.GetValueOrDefault(key, (.7, 0, 0)).Skill;
        var phone = 260;
        var cycleNo = 0;
        for (var cycleStart = start; cycleStart <= today && (stop is null || cycleStart <= stop); cycleStart = cycleStart.AddDays(RecoveryPlanRules.CycleDays))
        {
            var cycleEnd = cycleStart.AddDays(RecoveryPlanRules.CycleDays - 1);
            var active = cycleEnd >= today;
            var activated = At(cycleStart, 20, 30);
            var cycle = await Save(new RecoveryCycle
            {
                PublicId = Guid.NewGuid(), PersonId = person.Id, CycleNo = ++cycleNo, Kind = "Standard", Status = active ? "Active" : "Ended",
                PolicyVersion = RecoveryPlanRules.Policy, TimeZoneId = Zone, StartLocalDate = cycleStart, EndLocalDate = cycleEnd,
                ActivatedAtUtc = activated, EndedAtUtc = active ? null : At(cycleEnd.AddDays(1), 0), CreatedAtUtc = activated.AddMinutes(-5)
            });
            var revision = await Save(new PlanRevision
            {
                CycleId = cycle.Id, RevisionNo = 1, ChangeKind = "Initial", GoalCode = plan.Goal, PolicyVersion = cycle.PolicyVersion,
                EffectiveFromLocalDate = cycleStart, Reason = cycleNo == 1 ? "Plan from Quick Setup answers." : "Continued with the same preferences after the cycle review.",
                PlanJson = JsonSerializer.Serialize(document, RecoveryPlanRules.Json), Status = "Accepted", AcceptedAtUtc = activated, CreatedAtUtc = activated.AddMinutes(-5)
            });
            db.Add(PersonalRecords.Audit(person.Id, nameof(RecoveryCycle), cycle.Id, "RecoveryPlanActivated", new { cycle.CycleNo, cycleStart }, activated));
            if (!active)
                db.Add(PersonalRecords.Audit(person.Id, nameof(RecoveryCycle), cycle.Id, "RecoveryCycleEnded",
                    new { cycle.EndLocalDate, cycle.EndedAtUtc }, cycle.EndedAtUtc!.Value));

            for (var day = cycleStart; day <= cycleEnd; day = day.AddDays(1))
            {
                var offset = (day.DayNumber - cycleStart.DayNumber) % 7;
                var past = day < today;
                var engaged = past && (stop is null || day <= stop);
                // Routine: one action per day; self-reported check-ins create the Garden's flowers.
                var routineDone = engaged && random.NextDouble() < plan.Routine;
                db.Add(new ScheduledAction { CycleId = cycle.Id, PersonId = person.Id, PlanRevisionId = revision.Id, ActionKind = "Routine",
                    RoutineId = routine.Id, LocalDate = day, Status = !past ? "Due" : routineDone ? "Completed" : "Missed", CreatedAtUtc = activated });
                if (routineDone || engaged && random.NextDouble() < .08)
                {
                    var at = At(day, 19 + random.Next(0, 3), random.Next(0, 59));
                    db.Add(new RoutineCheckIn { RoutineId = routine.Id, PersonId = person.Id, LocalDate = day, State = routineDone ? "Done" : "Skipped",
                        RecordedAtUtc = at, CreatedAtUtc = at });
                }
                // Weekly review on the last day of each plan week.
                if (offset == 6)
                {
                    var reviewed = engaged && random.NextDouble() < plan.Diligence;
                    db.Add(new ScheduledAction { CycleId = cycle.Id, PersonId = person.Id, PlanRevisionId = revision.Id, ActionKind = "WeeklyReview",
                        LocalDate = day, Status = !past ? "Due" : reviewed ? "Completed" : "Missed", CreatedAtUtc = activated });
                    if (reviewed)
                    {
                        phone = Math.Max(85, phone - random.Next(0, 18));
                        db.Add(new WeeklyReview { CycleId = cycle.Id, WeekNo = (byte)((day.DayNumber - cycleStart.DayNumber) / 7 + 1),
                            ManageabilityCode = new[] { "about-right", "a-stretch", "about-right", "too-light" }[random.Next(4)],
                            FitCode = random.NextDouble() < .8 ? "good-fit" : "mixed", ReportedPhoneMinutesPerDay = (short)phone,
                            DecisionCode = random.NextDouble() < .7 ? "KeepPace" : "AcceptNext", ReviewedAtUtc = At(day, 21, 10), CreatedAtUtc = At(day, 21, 10) });
                    }
                }
                // Scheduled practice on the chosen plan days.
                var slot = Array.IndexOf(plan.Days, offset);
                if (slot < 0) continue;
                var type = plan.Types[slot % plan.Types.Length];
                var exercise = Pick(type, levels[type], day, history, ref rotation);
                var practiced = engaged && random.NextDouble() < plan.Diligence;
                var action = new ScheduledAction
                {
                    CycleId = cycle.Id, PersonId = person.Id, PlanRevisionId = revision.Id, ActionKind = "Practice",
                    PracticeVersionId = practices[exercise.Code].Version.Id, LocalDate = day,
                    Status = !past ? "Due" : practiced ? "Completed" : "Missed", CreatedAtUtc = activated
                };
                db.Add(action);
                if (!practiced) continue;
                await db.SaveChangesAsync(ct);
                var attempt = await Practice(person.Id, exercise, day, "Plan", action.Id, history, skill, levels);
                action.CompletedAttemptId = attempt.Id;
                await Progress(person.Id, type, history, levels, afterAttempt, attempt, skill);

                // Optional practice on the same day for keen learners (at most two a day, outside reward cooldown).
                if (random.NextDouble() < plan.OnDemand)
                {
                    var optionalType = plan.Types[random.Next(plan.Types.Length)];
                    var optional = Pick(optionalType, levels[optionalType], day, history, ref rotation, avoidCooldown: true);
                    if (!Recent(history, optional.Code, day))
                    {
                        var extra = await Practice(person.Id, optional, day, "OnDemand", null, history, skill, levels);
                        await Progress(person.Id, optionalType, history, levels, afterAttempt, extra, skill);
                    }
                }
            }
            await db.SaveChangesAsync(ct);
        }
    }

    private PracticeExercise Pick(string type, short level, DateOnly day, List<Done> history, ref int rotation, bool avoidCooldown = false)
    {
        var candidates = practices.Values.Select(item => item.Exercise).Where(item => item.Type == type && item.Level == level)
            .OrderBy(item => item.Code).ToArray();
        rotation++;
        var fresh = candidates.Where(item => !Recent(history, item.Code, day)).ToArray();
        var pool = fresh.Length > 0 && (avoidCooldown || random.NextDouble() < .85) ? fresh : candidates;
        return pool[rotation % pool.Length];
    }

    private static bool Recent(List<Done> history, string code, DateOnly day) =>
        history.Any(row => row.Code == code && row.Date <= day && row.Date > day.AddDays(-PracticeCatalog.CooldownDays) && RewardCodes.Contains(row.Outcome));

    private async Task<PracticeAttempt> Practice(long person, PracticeExercise exercise, DateOnly day, string source, long? action,
        List<Done> history, double skill, Dictionary<string, short> levels)
    {
        var chance = Math.Clamp(skill - (exercise.Level - 1) * .06 + (random.NextDouble() * .1 - .05), .35, .98);
        var correct = exercise.Key.Count(_ => random.NextDouble() < chance);
        var score = Math.Round(correct / (decimal)exercise.Key.Length, 4);
        var recent = Recent(history, exercise.Code, day);
        var outcome = exercise.Type == "depth" ? (recent ? "DepthScoredCooldown" : "DepthScoredReward") :
            exercise.Interactive && score < PracticeCatalog.PassingScore ? PracticeCatalog.BelowThreshold :
            recent ? PracticeCatalog.Cooldown : PracticeCatalog.Reward;
        var started = At(day, source == "Plan" ? 18 : 21, random.Next(0, 45));
        var ended = started.AddMinutes(exercise.Minutes + random.Next(0, 4)).AddSeconds(random.Next(0, 59));
        var attempt = await Save(new PracticeAttempt
        {
            PublicId = Guid.NewGuid(), PersonId = person, PracticeVersionId = practices[exercise.Code].Version.Id, Source = source,
            ScheduledActionId = action, Status = "Completed", Valid = true, OutcomeCode = outcome, ScoreValue = score,
            Title = exercise.Title, StartedAtUtc = started, EndedAtUtc = ended, CreatedAtUtc = started
        });
        var listening = exercise.Type == "listening";
        db.Add(PersonalRecords.Audit(person, nameof(PracticeAttempt), attempt.Id, "PracticeStarted",
            new { answers = new int?[exercise.Key.Length], mode = "standard", observed = false }, started));
        db.Add(PersonalRecords.Audit(person, nameof(PracticeAttempt), attempt.Id, "PracticeAnswersSubmitted", new
        {
            answers = exercise.Key.Select((answer, i) => i < correct ? answer : (answer + 1) % exercise.Questions[i].Options.Length).ToArray(),
            mode = "standard", observed = exercise.Type == "visual-observation",
            audioStartedAt = listening ? started.AddSeconds(20) : (DateTime?)null, audioReady = listening
        }, ended));
        history.Add(new Done(attempt.Id, exercise.Code, exercise.Type, exercise.Level, day, outcome, score));
        return attempt;
    }

    // Mirrors PracticeCatalog.Levels: three distinct examples on three distinct days at the current level,
    // each rewarded with at least 75%, make the next level available; the learner then chooses it.
    private async Task Progress(long person, string type, List<Done> history, Dictionary<string, short> levels,
        Dictionary<string, long> afterAttempt, PracticeAttempt latest, double skill)
    {
        var level = levels[type];
        if (level >= PracticeCatalog.MaxLevel) return;
        var evidence = history.Where(row => row.Type == type && row.Level == level && row.Id > afterAttempt[type] &&
            RewardCodes.Contains(row.Outcome) && row.Score >= PracticeCatalog.PassingScore).ToArray();
        if (evidence.Select(row => row.Code).Distinct().Count() < PracticeCatalog.RequiredExamples ||
            evidence.Select(row => row.Date).Distinct().Count() < PracticeCatalog.RequiredDays) return;
        // Less confident learners stay at their level for a while before moving on.
        if (skill < .7 && random.NextDouble() < .6) return;
        var next = (short)(level + 1);
        var at = latest.EndedAtUtc!.Value.AddMinutes(2);
        db.Add(PersonalRecords.Audit(person, nameof(IndividualProfile), person, "PracticeLevelChosen",
            new PracticeLevelDecision(type, "next", next, latest.Id), at));
        await db.SaveChangesAsync(ct);
        levels[type] = next;
        afterAttempt[type] = latest.Id;
    }
}
