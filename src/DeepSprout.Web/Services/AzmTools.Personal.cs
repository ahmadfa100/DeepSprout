using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Controllers;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Tools for the Individual workspace: Home, Roadmap, Activities, Garden, Insights and Digital Shield.
public sealed partial class AzmTools
{
    private static readonly string[] OpenCycle = ["Preview", "Active", "ReviewDue", "Paused"];

    private Task<RecoveryCycle?> CurrentCycle(long personId, CancellationToken ct) =>
        db.Set<RecoveryCycle>().AsNoTracking().Where(cycle => cycle.PersonId == personId)
            .OrderByDescending(cycle => OpenCycle.Contains(cycle.Status)).ThenByDescending(cycle => cycle.CycleNo)
            .FirstOrDefaultAsync(ct);

    private static string TrainingLink(string? type, string? code) =>
        type is not null && TrainingKeys.TryGetValue(type, out var key)
            ? $"/member/activities?session={key}" + (code is null ? "" : $"&practice={Uri.EscapeDataString(code)}")
            : "/member/activities";

    // ---- Home: what is next today -----------------------------------------------------------------

    private async Task<AzmToolResult> Today(AzmCaller caller, CancellationToken ct)
    {
        var cycle = await CurrentCycle(caller.PersonId, ct);
        var items = new List<object>();
        object? review = null;
        if (cycle is { Status: "Active" or "ReviewDue", StartLocalDate: { } start })
        {
            var today = RecoveryPlanRules.Today(caller.Now, cycle.TimeZoneId);
            var actions = await (from action in db.Set<ScheduledAction>().AsNoTracking()
                                 where action.CycleId == cycle.Id && action.PersonId == caller.PersonId &&
                                       (action.LocalDate == today || action.ActionKind == "WeeklyReview" &&
                                        action.Status == "Due" && action.LocalDate <= today)
                                 join version in db.Set<PracticeVersion>() on action.PracticeVersionId equals (long?)version.Id into versions
                                 from version in versions.DefaultIfEmpty()
                                 join definition in db.Set<PracticeDefinition>() on version.DefinitionId equals definition.Id into definitions
                                 from definition in definitions.DefaultIfEmpty()
                                 join routine in db.Set<OfflineRoutine>() on action.RoutineId equals (long?)routine.Id into routines
                                 from routine in routines.DefaultIfEmpty()
                                 orderby action.LocalDate, action.Id
                                 select new { action.ActionKind, action.Status, action.LocalDate, definition.Code, definition.Title,
                                     version.EstimatedMinutes, Routine = routine.Title }).ToListAsync(ct);
            foreach (var row in actions)
            {
                if (row.ActionKind == "WeeklyReview")
                {
                    var week = Math.Clamp((row.LocalDate.DayNumber - start.DayNumber) / 7 + 1, 1, 4);
                    review = new { week, dueOn = row.LocalDate, due = Readable(row.LocalDate), overdue = row.LocalDate < today };
                    continue;
                }
                var type = PracticeType(row.Code);
                items.Add(new
                {
                    kind = row.ActionKind == "Practice" ? "practice" : "routine",
                    title = row.ActionKind == "Practice" ? row.Title ?? "Scheduled practice" : row.Routine ?? "Offline routine",
                    family = type is null ? null : Families.GetValueOrDefault(type),
                    minutes = (int?)row.EstimatedMinutes,
                    status = row.Status,
                    href = row.ActionKind == "Practice" ? TrainingLink(type, row.Code) : "/member/activities#routine"
                });
            }
        }

        var soon = caller.Now.AddDays(7);
        var sessions = await (from registration in db.Set<SessionRegistration>().AsNoTracking()
                              join session in db.Set<Session>() on registration.SessionId equals session.Id
                              where registration.PersonId == caller.PersonId && registration.Status != "Cancelled" &&
                                    session.Status == "Published" && session.StartsAtUtc > caller.Now && session.StartsAtUtc < soon
                              orderby session.StartsAtUtc
                              select new { session.PublicId, session.Title, session.StartsAtUtc, session.TimeZoneId, registration.Status })
            .Take(3).ToListAsync(ct);
        var upcoming = sessions.Select(row => new
        {
            title = row.Title, startsLocal = LocalTime(row.StartsAtUtc, row.TimeZoneId), registration = row.Status,
            href = $"/member/explore?session={row.PublicId}#my-registrations"
        }).ToArray();
        var unread = await db.Set<Notification>().CountAsync(row => row.RecipientPersonId == caller.PersonId && row.Status == "Ready", ct);

        var facts = new
        {
            plan = cycle is null ? "no plan yet" : cycle.Status,
            today = Readable(caller.Today),
            dueToday = items,
            weeklyReview = review,
            upcomingRegisteredSessions = upcoming,
            unreadNotifications = unread,
            note = cycle is null ? "The person has no Recovery Plan yet. The Roadmap page shows their plan preview." :
                cycle.Status == "Preview" ? "The plan is a preview; it starts only when the person activates it on the Roadmap." : null
        };
        return new(facts, new AzmCard("today", new { items, review, upcoming, planStatus = cycle?.Status }));
    }

    // ---- Roadmap ----------------------------------------------------------------------------------

    private async Task<RecoveryPlanState?> PlanState(AzmCaller caller, CancellationToken ct)
    {
        // Reading the plan when no cycle exists would create a preview, so Azm only reads existing plans.
        if (!await db.Set<RecoveryCycle>().AnyAsync(cycle => cycle.PersonId == caller.PersonId, ct)) return null;
        return await ReadAction<RecoveryPlanController, RecoveryPlanState>(caller.Http, controller => controller.Read(ct));
    }

    private async Task<AzmToolResult> Plan(AzmCaller caller, CancellationToken ct)
    {
        var state = await PlanState(caller, ct);
        if (state is null)
            return new(new { plan = "none", note = "No Recovery Plan exists yet. Quick Setup creates the first preview." },
                new AzmCard("navigation", new { label = "Open Roadmap", href = Pages["roadmap"].Path }));
        var prefs = state.Plan?.Preferences;
        var day = state.StartsOn is { } start ? state.Today.DayNumber - start.DayNumber + 1 : (int?)null;
        var week = day is { } number ? Math.Clamp((number - 1) / 7 + 1, 1, 4) : (int?)null;
        var thisWeek = state.Actions.Where(action => state.StartsOn is { } start2 && week is { } current &&
                (action.Date.DayNumber - start2.DayNumber) / 7 + 1 == current && action.Kind != "WeeklyReview")
            .Select(action => new
            {
                date = Readable(action.Date), weekday = action.Date.DayOfWeek.ToString()[..3], kind = action.Kind.ToLowerInvariant(),
                title = action.Kind == "Practice" ? action.Title ?? Families.GetValueOrDefault(action.ActivityType ?? "") : "Offline routine",
                level = action.Level, status = action.Status
            }).ToArray();
        var reviews = state.ReviewWeeks.Select(item => new { week = item.Week, status = item.Status, dueOn = item.DueOn }).ToArray();
        var open = state.ReviewWeeks.FirstOrDefault(item => item.Status is "Due" or "Overdue");
        var upcoming = state.ReviewWeeks.Where(item => item.Status == "Upcoming").OrderBy(item => item.Week).FirstOrDefault();
        var facts = new
        {
            todayIs = Readable(state.Today),
            weeklyReviewNow = open is null
                ? $"No Weekly Review is open today. The next one opens {(upcoming is null ? "after this cycle" : Readable(upcoming.OpensOn))}."
                : $"The Week {open.Week} Weekly Review is OPEN now ({open.Status}, due {Readable(open.DueOn)}). Plan changes can be prepared now with weekly_review.",
            status = state.Status, cycle = state.CycleNumber, kind = state.Kind, goal = state.Goal,
            startsOn = state.StartsOn is { } begins ? Readable(begins) : null, endsOn = state.EndsOn is { } ends ? Readable(ends) : null, day, week,
            minutesPerPractice = prefs?.Minutes,
            practiceFamilies = prefs?.ActivityTypes.Select(type => Families.GetValueOrDefault(type, type)).ToArray(),
            practiceDaysPerWeek = prefs?.PracticeDays.Length,
            routine = prefs?.Routine is { } routine ? new { routine.Title, routine.Minutes, daysPerWeek = routine.Days.Length } : null,
            thisWeek,
            weeklyReviews = reviews.Select(item => new { item.week, item.status, due = Readable(item.dueOn) }),
            canEditPreview = state.CanEdit,
            howToChange = state.CanEdit
                ? "The preview can be edited on the Roadmap before activation."
                : "An active plan changes only through the Weekly Review when its window is open. Past days are never rewritten."
        };
        return new(facts, new AzmCard("plan", new
        {
            status = state.Status, day, week, endsOn = state.EndsOn, goal = state.Goal,
            minutes = prefs?.Minutes, daysPerWeek = prefs?.PracticeDays.Length,
            families = prefs?.ActivityTypes.Select(type => Families.GetValueOrDefault(type, type)).ToArray(),
            thisWeek, reviews
        }));
    }

    // ---- Activities -------------------------------------------------------------------------------

    private static readonly Dictionary<string, string> FamilyInstructions = new()
    {
        ["depth"] = "Read one short passage with full attention, then answer questions about it. Scored by the app.",
        ["listening"] = "Listen to a short audio story once, then recall details. Scored by the app.",
        ["visual-observation"] = "Study a scene carefully and answer questions about what changed or what is there. Scored by the app.",
        ["digital-judgment"] = "Reason through a realistic online situation and choose the most careful response. Scored by the app."
    };

    private async Task<AzmToolResult> Activities(AzmCaller caller, CancellationToken ct)
    {
        var history = await catalog.History(caller.PersonId, ct);
        var levels = await catalog.Levels(caller.PersonId, history, ct);
        var published = await catalog.Published(ct);
        var items = Families.Keys.Select(type =>
        {
            var level = levels.TryGetValue(type, out var found) ? found : new PracticeLevel(1, 0, 0, null);
            var options = published.Where(item => item.Type == type && item.Level == level.Level).Take(3)
                .Select(item => new { item.Title, minutes = (int)item.Minutes, href = TrainingLink(type, item.Code) }).ToArray();
            return new
            {
                type, family = Families[type], level = (int)level.Level, nextLevelAvailable = level.Eligible,
                instructions = FamilyInstructions[type], options
            };
        }).ToArray();
        // Results come from the app's own answer checking; Azm may explain them but never changes them.
        var recent = history.Where(item => item.Attempt.Status == "Completed").OrderByDescending(item => item.Attempt.EndedAtUtc)
            .Take(3).Select(item => new
            {
                item.Attempt.Title, on = Readable(item.Date),
                family = item.Exercise is null ? null : Families.GetValueOrDefault(item.Exercise.Type),
                scorePercent = item.Attempt.ScoreValue is { } score ? (int?)Math.Round(score * 100) : null,
                evidence = "system-scored"
            }).ToArray();
        return new(new
        {
            families = items.Select(item => new { item.family, item.level, item.nextLevelAvailable, item.instructions,
                practices = item.options.Select(option => $"{option.Title} ({option.minutes} min)") }),
            familyCount = items.Length,
            recentlyCompleted = recent,
            rules = "Scores come only from the app's own answer checking. Levels change only by the app's level rules."
        }, new AzmCard("activities", new { items }));
    }

    private static string? PracticeType(string? code) => code switch
    {
        null => null,
        _ when code.StartsWith("practice-visual-observation-", StringComparison.Ordinal) => "visual-observation",
        _ when code.StartsWith("practice-digital-judgment-", StringComparison.Ordinal) => "digital-judgment",
        _ when code.Contains("listening", StringComparison.Ordinal) => "listening",
        _ when code.Contains("depth", StringComparison.Ordinal) => "depth",
        _ => null
    };

    // ---- Garden -----------------------------------------------------------------------------------

    private async Task<AzmToolResult> Garden(AzmCaller caller, CancellationToken ct)
    {
        var garden = await ReadAction<PersonalGardenController, PersonalGardenState>(caller.Http, controller => controller.Read(ct));
        if (garden is null) return Refuse("The Garden could not be loaded.");
        var trees = garden.Types.Select(tree => new
        {
            tree.Title, stage = garden.Policy.StageNames[Math.Min(tree.Stage, garden.Policy.StageNames.Length - 1)],
            achievements = tree.Sources.Length,
            recent = tree.Sources.OrderByDescending(source => source.On).Take(3)
                .Select(source => new { source.Title, on = source.On, source.Detail, evidence = source.Source }).ToArray()
        }).ToArray();
        var facts = new
        {
            trees,
            offlineRoutineDays = garden.RoutineDays.Length,
            flowers = garden.Flowers.Select(item => new { item.Detail, on = item.On, evidence = item.Source }),
            verifiedAttendance = garden.Rabbits.Select(item => new { item.Title, item.Detail, evidence = item.Source }),
            growthRule = $"A tree grows at {string.Join(", ", garden.Policy.TreeSteps)} reward-eligible scored practices. Flowers appear at {string.Join(", ", garden.Policy.FlowerAt)} self-reported routine days. Azm cannot add growth."
        };
        return new(facts, new AzmCard("garden", new
        {
            trees, routineDays = garden.RoutineDays.Length, flowers = garden.Flowers.Length, attendance = garden.Rabbits.Length
        }));
    }

    // ---- Insights ---------------------------------------------------------------------------------

    private sealed record Window(string Label, DateOnly From, DateOnly To);

    // Evidence for one period. Each number keeps its source: system-scored, self-reported, measured or supervisor-confirmed.
    private sealed record PeriodEvidence(string Label, DateOnly From, DateOnly To, int PlanPracticesScheduled,
        int PlanPracticesCompleted, int PlanPracticesNotDone, int ScoredAttempts, int? AverageScorePercent,
        int RoutineDaysDone, int RoutineDaysSkipped, int? BrowserMinutes, int BrowserDaysWithData,
        object[] SelfReportedPhoneMinutesPerDay, int SupervisorConfirmedAttendance);

    private async Task<AzmToolResult> Insights(AzmCaller caller, string period, bool compare, CancellationToken ct)
    {
        var cycle = await CurrentCycle(caller.PersonId, ct);
        var today = cycle is null ? caller.Today : RecoveryPlanRules.Today(caller.Now, cycle.TimeZoneId);
        Window window = period switch
        {
            "last-week" => new("Last 7 days before this week", today.AddDays(-13), today.AddDays(-7)),
            "last-28-days" => new("Last 28 days", today.AddDays(-27), today),
            "this-cycle" when cycle?.StartLocalDate is { } start => new("This cycle so far", start, today < cycle.EndLocalDate ? today : cycle.EndLocalDate!.Value),
            _ => new("Last 7 days", today.AddDays(-6), today)
        };
        var length = window.To.DayNumber - window.From.DayNumber + 1;
        var windows = new List<Window> { window };
        if (compare) windows.Insert(0, new Window("Previous period", window.From.AddDays(-length), window.From.AddDays(-1)));

        var measured = new List<PeriodEvidence>();
        foreach (var item in windows) measured.Add(await Evidence(caller.PersonId, item, ct));
        var chart = new
        {
            title = compare ? "This period compared with the previous one" : window.Label,
            periods = windows.Select(item => new { item.Label, from = item.From, to = item.To }),
            series = new object[]
            {
                new { label = "Plan practices completed", source = "System-scored", values = measured.Select(row => (int?)row.PlanPracticesCompleted).ToArray() },
                new { label = "Offline routine days (done)", source = "Self-reported", values = measured.Select(row => (int?)row.RoutineDaysDone).ToArray() },
                new { label = "Browser minutes on selected sites", source = "Measured by the browser extension", values = measured.Select(row => row.BrowserMinutes).ToArray() }
            }
        };
        return new(new
        {
            periods = measured.Select(item => new
            {
                item.Label, item.From, item.To,
                planPractices = $"{item.PlanPracticesCompleted} of {item.PlanPracticesScheduled} completed (system-scored), {item.PlanPracticesNotDone} not done",
                scoredAttempts = item.ScoredAttempts, averageScorePercent = item.AverageScorePercent,
                offlineRoutine = $"{item.RoutineDaysDone} days done, {item.RoutineDaysSkipped} skipped (self-reported)",
                browserUsage = item.BrowserMinutes is { } minutes
                    ? $"{minutes} minutes on selected sites over {item.BrowserDaysWithData} measured days (measured by the browser extension)"
                    : "NOT MEASURED: the browser extension sent no records for this period. The amount is unknown, not zero.",
                phoneMinutesPerDay = item.SelfReportedPhoneMinutesPerDay.Length == 0 ? "not reported" : (object)item.SelfReportedPhoneMinutesPerDay,
                supervisorConfirmedAttendance = item.SupervisorConfirmedAttendance
            }),
            sources = "System-scored = checked by the app. Self-reported = recorded by the person. Measured = the browser extension observed it. Supervisor-confirmed = attendance recorded by staff.",
            missingData = "A null value means nothing was recorded; it is not zero usage and not a relapse."
        }, new AzmCard("insights-chart", chart));
    }

    private async Task<PeriodEvidence> Evidence(long personId, Window window, CancellationToken ct)
    {
        var actions = await db.Set<ScheduledAction>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.ActionKind == "Practice" && row.LocalDate >= window.From && row.LocalDate <= window.To)
            .GroupBy(row => row.Status).Select(group => new { group.Key, Count = group.Count() }).ToListAsync(ct);
        var fromUtc = StartOfDayUtc(window.From);
        var toUtc = StartOfDayUtc(window.To.AddDays(1));
        var attempts = await db.Set<PracticeAttempt>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.Status == "Completed" && row.Valid == true && row.EndedAtUtc >= fromUtc && row.EndedAtUtc < toUtc)
            .Select(row => row.ScoreValue).ToListAsync(ct);
        var routine = await db.Set<RoutineCheckIn>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.LocalDate >= window.From && row.LocalDate <= window.To)
            .GroupBy(row => row.State).Select(group => new { group.Key, Days = group.Select(row => row.LocalDate).Distinct().Count() })
            .ToListAsync(ct);
        var usage = await db.Set<BrowserUsagePeriod>().AsNoTracking()
            .Where(row => row.PersonId == personId && row.LocalDate >= window.From && row.LocalDate <= window.To)
            .Select(row => new { row.LocalDate, row.ObservedSeconds, row.CoverageSeconds }).ToListAsync(ct);
        var reported = await (from review in db.Set<WeeklyReview>().AsNoTracking()
                              join cycle in db.Set<RecoveryCycle>() on review.CycleId equals cycle.Id
                              where cycle.PersonId == personId && review.ReviewedAtUtc >= fromUtc && review.ReviewedAtUtc < toUtc
                              select new { review.WeekNo, review.ReportedPhoneMinutesPerDay, review.DecisionCode }).ToListAsync(ct);
        var attendance = await db.Set<Attendance>().AsNoTracking()
            .CountAsync(row => row.PersonId == personId && (row.Status == "Present" || row.Status == "Late") &&
                row.RecordedAtUtc >= fromUtc && row.RecordedAtUtc < toUtc, ct);
        int Count(string status) => actions.Where(row => row.Key == status).Sum(row => row.Count);
        return new PeriodEvidence(window.Label, window.From, window.To,
            actions.Sum(row => row.Count), Count("Completed"),
            Count("Missed") + Count("Due"),
            attempts.Count,
            attempts.Count == 0 ? null : (int)Math.Round(attempts.Average(score => score ?? 0) * 100),
            routine.Where(row => row.Key == "Done").Sum(row => row.Days),
            routine.Where(row => row.Key == "Skipped").Sum(row => row.Days),
            // No rows means "not measured", which is different from zero minutes.
            usage.Count == 0 ? null : usage.Sum(row => row.ObservedSeconds) / 60,
            usage.Select(row => row.LocalDate).Distinct().Count(),
            reported.Where(row => row.ReportedPhoneMinutesPerDay != null)
                .Select(row => (object)new { week = row.WeekNo, minutes = row.ReportedPhoneMinutesPerDay }).ToArray(),
            attendance);
    }

    // Local plan dates use the plan's time zone (RecoveryPlanRules.TimeZone).
    private static DateTime StartOfDayUtc(DateOnly date) =>
        TimeZoneInfo.ConvertTimeToUtc(date.ToDateTime(TimeOnly.MinValue),
            TimeZoneInfo.FindSystemTimeZoneById(RecoveryPlanRules.TimeZone));

    // ---- Digital Shield ---------------------------------------------------------------------------

    private async Task<AzmToolResult> Shield(AzmCaller caller, CancellationToken ct)
    {
        var profile = await Profile(caller.PersonId, ct);
        var usageDays = await db.Set<BrowserUsagePeriod>().AsNoTracking()
            .Where(row => row.PersonId == caller.PersonId).Select(row => row.LocalDate).Distinct().CountAsync(ct);
        var state = caller.Client?.ShieldState;
        var facts = new
        {
            extensionStatusReportedByThisBrowser = state ?? "unknown (this page could not ask the extension)",
            detail = caller.Client?.ShieldDetail,
            connected = state is "Connected" or "Protection Active" or "Reminder Active" or "Protection Expired",
            browserUsageDaysRecorded = usageDays,
            supportedSites = ShieldSites.Values.Distinct(),
            limits = "Digital Shield works only in this desktop Chrome browser through the extension. It cannot see or block phone apps. Nothing can be blocked while the extension is disconnected.",
            savedSettingsOnServer = profile?.ShieldSettingsJson is not null
        };
        return new(facts, new AzmCard("shield-status", new { state = state ?? "Unknown", usageDays, href = Pages["shield"].Path }));
    }

    private static AzmToolResult ProposeShield(AzmCaller caller, JsonElement args, string kind)
    {
        var domains = ArgList(args, "sites").Select(site => site.ToLowerInvariant().Replace("www.", "").Split('.')[0])
            .Select(site => ShieldSites.GetValueOrDefault(site)).OfType<string>().Distinct().ToArray();
        var minutes = ArgInt(args, "minutes");
        var max = kind == "protection" ? 120 : 240;
        if (domains.Length == 0) return Refuse($"Choose supported sites: {string.Join(", ", ShieldSites.Values.Distinct())}.");
        if (minutes is null || minutes < 1 || minutes > max) return Refuse($"Choose between 1 and {max} minutes.");
        var state = caller.Client?.ShieldState;
        var connected = state is "Connected" or "Protection Active" or "Reminder Active" or "Protection Expired";
        return new(new
        {
            ok = true, prepared = $"A {kind} card is shown. Nothing changes until the person confirms it.",
            sites = domains, minutes, extensionStatusReportedByThisBrowser = state ?? "unknown",
            warning = connected ? null : "The extension is not connected in this browser, so it cannot be applied until it is connected."
        }, new AzmCard(kind == "protection" ? "protection" : "usage-reminder", new { domains, minutes, state = state ?? "Unknown" }));
    }

    // Models read "Sunday 20 December" far more reliably than "2026-12-20".
    internal static string Readable(DateOnly date) => date.ToString("dddd d MMMM", System.Globalization.CultureInfo.InvariantCulture);

    private static string LocalTime(DateTime utc, string zone)
    {
        try
        {
            var local = TimeZoneInfo.ConvertTimeFromUtc(DateTime.SpecifyKind(utc, DateTimeKind.Utc), TimeZoneInfo.FindSystemTimeZoneById(zone));
            return local.ToString("ddd d MMM, HH:mm", System.Globalization.CultureInfo.InvariantCulture);
        }
        catch (TimeZoneNotFoundException)
        {
            return utc.ToString("ddd d MMM, HH:mm 'UTC'", System.Globalization.CultureInfo.InvariantCulture);
        }
    }
}
