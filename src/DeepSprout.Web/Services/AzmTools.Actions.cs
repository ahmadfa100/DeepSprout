using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Controllers;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Personal action tools. Each one prepares a card with real current values. Nothing changes until the person
// presses the card's confirm button, which calls the existing endpoint for that workflow:
//   start_practice        -> opens the practice in Activities (the attempt starts there, in focus mode)
//   check_in_routine      -> PUT /api/offline-routines/{id}/check-in   (self-reported, today only)
//   propose_routine_change-> PUT /api/offline-routines/{id}
//   weekly_review         -> POST /api/recovery-plan/weekly-review/preview, then /weekly-review
//   prepare_registration  -> POST /api/initiative-sessions/{id}/register, or the Explore form for applications and bookings
//   change_automation     -> PATCH or DELETE /api/azm/automations/{id}
//   review_practice       -> reads a completed attempt through the existing attempt API (read only)
public sealed partial class AzmTools
{
    // ---- Practices ------------------------------------------------------------------------------

    private async Task<AzmToolResult> StartPractice(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var wanted = Arg(args, "practice");
        if (wanted is not null && !Families.ContainsKey(wanted)) return Refuse("Choose one of the four practice families.");
        // The plan's practice for today comes first: completing it is what the plan counts.
        var cycle = await CurrentCycle(caller.PersonId, ct);
        if (cycle is { Status: "Active" or "ReviewDue" })
        {
            var today = RecoveryPlanRules.Today(caller.Now, cycle.TimeZoneId);
            var planned = await (from action in db.Set<ScheduledAction>().AsNoTracking()
                                 join version in db.Set<PracticeVersion>() on action.PracticeVersionId equals (long?)version.Id
                                 join definition in db.Set<PracticeDefinition>() on version.DefinitionId equals definition.Id
                                 where action.CycleId == cycle.Id && action.PersonId == caller.PersonId && action.ActionKind == "Practice" &&
                                       action.Status == "Due" && action.LocalDate == today
                                 select new { definition.Code, definition.Title, version.EstimatedMinutes, version.DifficultyTier })
                .ToListAsync(ct);
            var match = planned.FirstOrDefault(row => wanted is null || PracticeType(row.Code) == wanted);
            if (match is not null)
            {
                var type = PracticeType(match.Code)!;
                return PracticeCard(type, match.Title, match.EstimatedMinutes ?? 5, match.DifficultyTier, match.Code, planned: true);
            }
        }
        // Otherwise an optional practice from the published catalog at the person's own level.
        var history = await catalog.History(caller.PersonId, ct);
        var levels = await catalog.Levels(caller.PersonId, history, ct);
        var published = await catalog.Published(ct);
        var family = wanted ?? Families.Keys.FirstOrDefault(key => published.Any(item => item.Type == key)) ?? "depth";
        var level = levels.TryGetValue(family, out var found) ? found.Level : (short)1;
        var done = history.Select(item => item.Exercise?.Code).ToHashSet();
        var pick = published.Where(item => item.Type == family && item.Level == level)
            .OrderBy(item => done.Contains(item.Code)).FirstOrDefault();
        if (pick is null) return Refuse($"No {Families[family]} practice is published at level {level} right now.");
        return PracticeCard(family, pick.Title, pick.Minutes, pick.Level, pick.Code, planned: false);
    }

    private static AzmToolResult PracticeCard(string type, string title, short minutes, short level, string code, bool planned) => new(new
    {
        ok = true, practice = title, family = Families[type], minutes, level, plannedForToday = planned,
        prepared = "A Start button is shown. The practice opens in its own focused screen and is scored only by the app; Azm stays out of the way during it."
    }, new AzmCard("practice-start", new
    {
        type, family = Families[type], title, minutes, level, planned, instructions = FamilyInstructions[type],
        href = TrainingLink(type, code)
    }));

    // Post-practice review: only completed attempts, through the same attempt API the practice screen uses.
    // That API reveals correct answers and explanations only after an attempt is completed, so Azm can never
    // reveal anything during an official scored attempt, and it cannot change scores or Garden rewards.
    private async Task<AzmToolResult> ReviewPractice(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var title = Arg(args, "practice_title");
        var attempts = db.Set<PracticeAttempt>().AsNoTracking().Where(row => row.PersonId == caller.PersonId);
        if (await attempts.AnyAsync(row => row.Status == "Started" || row.Status == "Paused", ct) &&
            caller.Client?.ActivityInProgress == true)
            return Refuse("A practice is in progress. Azm explains results only after it is finished.");
        var latest = await attempts.Where(row => row.Status == "Completed" && (title == null || row.Title!.Contains(title)))
            .OrderByDescending(row => row.EndedAtUtc).Select(row => new { row.PublicId, row.Title }).FirstOrDefaultAsync(ct);
        if (latest is null) return Refuse(title is null ? "No completed practice yet." : $"No completed practice called \"{title}\".");
        var state = await ReadAction<DepthPracticeController, DepthPracticeAttemptState>(caller.Http,
            controller => controller.Read(latest.PublicId, ct));
        if (state is null || state.Status != "Completed") return Refuse("That practice result could not be loaded.");
        var questions = state.Questions.Select((question, index) => new
        {
            number = index + 1, question = question.Prompt,
            yourAnswer = state.Answers.ElementAtOrDefault(index) is int chosen && chosen < question.Options.Length ? question.Options[chosen] : "no answer",
            correctAnswer = question.Answer is int answer && answer < question.Options.Length ? question.Options[answer] : null,
            correct = question.Answer is int key && state.Answers.ElementAtOrDefault(index) == key,
            explanation = question.Explanation
        }).ToArray();
        var passage = state.Content.Length > 1500 ? state.Content[..1500] + "…" : state.Content;
        return new(new
        {
            practice = state.Title, score = state.Result is { } result ? $"{result.CorrectCount} of {result.QuestionCount} correct" : "not scored",
            evidence = state.Result?.EvidenceTier ?? "system-scored", questions, passage = passage.Length > 0 ? passage : null,
            rule = "This is a review of a finished attempt. The score and Garden rewards are final and are not changed by this conversation."
        }, new AzmCard("practice-review", new
        {
            title = state.Title, score = state.Result is { } r ? new { r.CorrectCount, r.QuestionCount } : null,
            questions = questions.Select(q => new { q.number, q.question, q.yourAnswer, q.correctAnswer, q.correct, q.explanation })
        }));
    }

    // ---- Offline routines -----------------------------------------------------------------------

    private async Task<(OfflineRoutine Routine, RoutineSchedule Schedule)?> FindRoutine(AzmCaller caller, string? name, CancellationToken ct)
    {
        var routines = await db.Set<OfflineRoutine>().AsNoTracking()
            .Where(row => row.PersonId == caller.PersonId && row.Status != "Archived").ToListAsync(ct);
        var items = await RoutineRecords.Read(db, caller.PersonId, ct);
        OfflineRoutine? routine = name is null
            ? routines.Count == 1 ? routines[0] : routines.FirstOrDefault(row =>
                items.FirstOrDefault(item => item.Id == $"sql-routine-{row.Id}")?.Schedule.LastOrDefault() is { } current &&
                RoutineRecords.Includes(current, caller.Today, DateOnly.MinValue))
            : routines.FirstOrDefault(row => row.Title.Contains(name, StringComparison.OrdinalIgnoreCase)) ??
              routines.FirstOrDefault(row => name.Split(' ').Any(word => word.Length > 3 && row.Title.Contains(word, StringComparison.OrdinalIgnoreCase)));
        if (routine is null) return null;
        var schedule = items.First(item => item.Id == $"sql-routine-{routine.Id}").Schedule.Last();
        return (routine, schedule);
    }

    private async Task<AzmToolResult> CheckInRoutine(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var status = Arg(args, "status") ?? "done";
        if (status is not ("done" or "skipped")) return Refuse("A routine can be marked done or skipped.");
        if (await FindRoutine(caller, Arg(args, "routine"), ct) is not { } found)
            return Refuse("I could not find that routine. The Activities page lists your offline routines.");
        if (found.Routine.Status != "Active") return Refuse("This routine is paused. Resume it before checking it in.");
        var today = PracticeCatalog.LocalDate(caller.Now);
        var current = await db.Set<RoutineCheckIn>().AsNoTracking().Where(row => row.RoutineId == found.Routine.Id &&
            row.PersonId == caller.PersonId && row.LocalDate == today).Select(row => row.State).SingleOrDefaultAsync(ct);
        return new(new
        {
            ok = true, routine = found.Routine.Title, today = Readable(today), currentState = current ?? "not recorded", proposed = status,
            prepared = "A confirmation card is shown. It is saved as self-reported only if the person confirms it themselves. Only today can be recorded."
        }, new AzmCard("routine-checkin", new
        {
            id = found.Routine.Id, title = found.Routine.Title, date = today, current = current?.ToLowerInvariant(), status
        }));
    }

    private async Task<AzmToolResult> ProposeRoutineChange(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        if (await FindRoutine(caller, Arg(args, "routine"), ct) is not { } found)
            return Refuse("I could not find that routine. The Activities page lists your offline routines.");
        var before = found.Schedule;
        var days = ArgList(args, "days").Select(day => Array.IndexOf(AzmPreferences.DayCodes, day.ToLowerInvariant()[..Math.Min(3, day.Length)]))
            .Where(day => day >= 0).Distinct().Order().ToArray();
        var minutes = ArgInt(args, "minutes");
        if (minutes is < 1 or > 120) return Refuse("A routine can last 1 to 120 minutes.");
        var pause = Arg(args, "action") switch { "pause" => true, "resume" => false, _ => before.Paused };
        var after = new
        {
            title = found.Routine.Title,
            days = days.Length > 0 ? days : before.Days,
            recurrence = before.Recurrence,
            paused = pause,
            durationMinutes = minutes ?? before.DurationMinutes,
            hint = found.Routine.Hint
        };
        if (after.days.SequenceEqual(before.Days) && after.paused == before.Paused && after.durationMinutes == before.DurationMinutes)
            return Refuse("That is already how this routine is set up.");
        return new(new
        {
            ok = true, routine = found.Routine.Title,
            before = new { days = before.Days.Select(day => AzmPreferences.DayCodes[day]), before.Paused, minutes = before.DurationMinutes },
            after = new { days = after.days.Select(day => AzmPreferences.DayCodes[day]), after.paused, minutes = after.durationMinutes },
            prepared = "A before/after card is shown. Nothing changes until the person confirms. Past check-ins stay as recorded."
        }, new AzmCard("routine-change", new
        {
            id = found.Routine.Id,
            before = new { days = before.Days, paused = before.Paused, minutes = before.DurationMinutes },
            after
        }));
    }

    // ---- Weekly Review: conducted together, confirmed through the existing preview and confirm actions --------

    private async Task<AzmToolResult> WeeklyReview(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var state = await PlanState(caller, ct);
        if (state?.Plan is null || state.Status is not ("Active" or "ReviewDue" or "Ended"))
            return Refuse(state?.CanEdit == true
                ? "The plan is still a preview. The person can edit it directly on the Roadmap before activating it."
                : "There is no active plan to review.");
        var open = state.ReviewWeeks.FirstOrDefault(item => item.Status is "Due" or "Overdue");
        // Only a window that opens in the future is "next"; a past window that was completed or missed is not.
        var next = state.ReviewWeeks.Where(item => item.Status is not ("Completed" or "Due" or "Overdue") && item.OpensOn > state.Today)
            .OrderBy(item => item.OpensOn).FirstOrDefault();
        if (open is null)
            return new(new
            {
                ok = false,
                reason = "Plan changes happen through the Weekly Review, and no review window is open today.",
                nextReviewOpensOn = next is null ? "after this cycle" : Readable(next.OpensOn)
            }, new AzmCard("navigation", new { label = "Open the Adjust tab", href = Pages["adjust"].Path }));

        var current = state.Plan.Preferences;
        var feeling = Arg(args, "feeling");
        var days = ArgInt(args, "practice_days");
        var minutes = ArgInt(args, "minutes");
        var practice = Arg(args, "practice");
        if (feeling is not null and not ("too-light" or "about-right" or "a-stretch" or "too-much")) feeling = null;
        if (practice is not null && !Families.ContainsKey(practice)) return Refuse("Choose one of the four practice families.");
        if (minutes is not null and not (5 or 10 or 15 or 20)) return Refuse("Practices can be 5, 10, 15 or 20 minutes.");
        var maxDays = state.Kind == "Maintenance" ? RecoveryPlanRules.MaintenancePracticeDays : 5;
        if (days is not null && (days < 1 || days > maxDays)) return Refuse($"Choose between 1 and {maxDays} practice days.");

        var adjusting = days is not null || minutes is not null || practice is not null;
        // When the person asked for a change but did not say how the week felt, the direction of the change suggests it.
        feeling ??= !adjusting ? null : (days ?? current.PracticeDays.Length) < current.PracticeDays.Length || (minutes ?? current.Minutes) < current.Minutes
            ? "too-much" : "too-light";
        var choice = adjusting ? "adjust" : feeling switch { null => null, "about-right" => "keep", _ => "accept" };
        var card = ReviewCard(state, open, maxDays, feeling, choice, adjusting ? new
        {
            activityType = practice ?? current.ActivityTypes[0],
            days = days ?? Math.Min(current.PracticeDays.Length, maxDays),
            minutes = minutes ?? current.Minutes
        } : null);
        return new(new
        {
            ok = true,
            prepared = "The Weekly Review card is shown with its questions and the person's current plan. Nothing changes until they preview and confirm it.",
            reviewWeek = open.Week, overdue = open.Status == "Overdue", prefilled = new { feeling, choice },
            currentMinutes = current.Minutes, currentDays = current.PracticeDays.Length,
            rule = "Only remaining dates are rescheduled; recorded history stays unchanged."
        }, card);
    }

    internal static AzmCard ReviewCard(RecoveryPlanState state, RecoveryReviewWindow open, int maxDays, string? feeling, string? choice, object? adjustment)
    {
        var current = state.Plan!.Preferences;
        return new AzmCard("weekly-review", new
        {
            cycleId = state.CycleId, week = open.Week, overdue = open.Status == "Overdue", opensOn = open.OpensOn,
            current = new
            {
                minutes = current.Minutes, days = current.PracticeDays.Length, activityType = current.ActivityTypes[0],
                families = current.ActivityTypes.Select(type => Families.GetValueOrDefault(type, type)).ToArray()
            },
            maxDays, families = Families.Select(item => new { id = item.Key, name = item.Value }),
            answers = new { manageable = feeling, fit = choice == "keep" ? "good-fit" : feeling is null ? null : "mixed", choice, adjustment }
        });
    }

    // Moving one plan practice to another date is not a rule of the server plan (only the browser-local demo
    // plan supports it). Azm says so and offers the workflow that does change future dates: the Weekly Review.
    private async Task<AzmToolResult> RescheduleActivity(AzmCaller caller, CancellationToken ct)
    {
        var review = await WeeklyReview(caller, default, ct);
        return new(new
        {
            ok = false,
            reason = "DeepSprout's plan does not move a single scheduled practice to another date. Future practice days change through the Weekly Review (fewer days, other minutes or another practice).",
            alternative = review.Card?.Type == "weekly-review" ? "The Weekly Review is open now; its card is shown." : "The next Weekly Review is where future days can change.",
            skipping = "A practice that is not done today simply stays missed; it does not affect earlier results."
        }, review.Card);
    }

    // ---- Registrations: preview with the real terms, then the existing booking workflow -------------------

    private async Task<AzmToolResult> PrepareRegistration(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var name = Arg(args, "title");
        if (name is null || name.Length < 3) return Refuse("Say which opportunity, by its title.");
        var all = await Opportunities(caller.Http, ct);
        var matches = all.Where(item => item.Title.Contains(name, StringComparison.OrdinalIgnoreCase) ||
            name.Contains(item.Title, StringComparison.OrdinalIgnoreCase)).ToList();
        if (matches.Count == 0)
        {
            var words = name.Split(' ', StringSplitOptions.RemoveEmptyEntries).Where(word => word.Length > 3).ToArray();
            matches = all.Where(item => words.Count(word => item.Title.Contains(word, StringComparison.OrdinalIgnoreCase)) >= Math.Max(1, words.Length - 1)).ToList();
        }
        if (Arg(args, "kind") is "initiative" or "session" or "outdoor" && matches.Count > 1)
            matches = matches.Where(item => item.Kind == Arg(args, "kind")).ToList();
        if (matches.Count == 0) return Refuse("Nothing published has that title. Search first, then choose one of the results.");
        if (matches.Count > 1)
            return new(new { ok = false, reason = "Several opportunities match. Ask which one.", candidates = matches.Take(4).Select(item => new { item.Kind, item.Title, item.When }) });
        var item = matches[0];
        var label = item.Kind switch { "session" => "session registration", "outdoor" => "outdoor activity booking", _ => "initiative application" };
        return new(new
        {
            ok = true, kind = item.Kind, item.Title, item.When, item.Status, item.Organizer,
            prepared = item.Kind == "session"
                ? "A registration card is shown with the session's current terms and consent. The person registers only by confirming it."
                : $"A preview card is shown. The {label} form in Explore asks for the eligibility and consent answers; Azm does not fill them in.",
            rule = "Eligibility, capacity and consent are checked by DeepSprout when the person submits."
        }, new AzmCard("registration", new { kind = item.Kind, id = item.Id, title = item.Title, organizer = item.Organizer, when = item.When, status = item.Status, href = item.Href }));
    }

    // ---- Automations: edit, pause, resume, delete ---------------------------------------------------

    private async Task<AzmToolResult> ChangeAutomation(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var profile = await Profile(caller.PersonId, ct);
        var list = profile is null ? [] : AzmPreferences.Automations(profile);
        if (list.Count == 0) return Refuse("There are no saved automations yet.");
        var which = Arg(args, "which");
        var found = which is null && list.Count == 1 ? list[0]
            : list.FirstOrDefault(item => which is not null && (item.Text.Contains(which, StringComparison.OrdinalIgnoreCase) ||
                (item.Topic ?? "").Contains(which, StringComparison.OrdinalIgnoreCase) || item.Kind.Contains(which, StringComparison.OrdinalIgnoreCase)));
        // "Delete my evening walk reminder": otherwise the automation sharing the most words with what the person said.
        if (found is null && which is not null)
        {
            var words = which.ToLowerInvariant().Split([' ', ',', '.', '"', '“', '”'], StringSplitOptions.RemoveEmptyEntries)
                .Where(word => word.Length > 3 && word is not ("reminder" or "reminders" or "alert" or "alerts" or "delete" or "remove" or "pause" or "resume")).ToArray();
            found = list.Select(item => (item, score: words.Count(word => $"{item.Text} {item.Topic}".Contains(word, StringComparison.OrdinalIgnoreCase))))
                .Where(match => match.score > 0).OrderByDescending(match => match.score).Select(match => match.item).FirstOrDefault();
        }
        if (found is null)
            return new(new { ok = false, reason = "Ask which automation.", saved = list.Select(item => new { item.Kind, item.Text, item.Time, item.Paused }) });
        var action = Arg(args, "action") ?? "edit";
        if (action is not ("edit" or "pause" or "resume" or "delete")) return Refuse("Automations can be edited, paused, resumed or deleted.");
        var days = AzmPreferences.SortDays(ArgList(args, "days").Select(day => day.ToLowerInvariant()));
        var proposed = found with
        {
            Paused = action == "pause" || action != "resume" && found.Paused,
            Text = action == "edit" ? Arg(args, "text") ?? found.Text : found.Text,
            Days = action == "edit" && days.Length > 0 ? days : found.Days,
            Time = action == "edit" ? Arg(args, "time") ?? found.Time : found.Time
        };
        if (action == "edit" && AzmPreferences.Validate(proposed.Kind, proposed.Text, proposed.Days, proposed.Time, proposed.Topic) is { } error)
            return Refuse(error);
        return new(new
        {
            ok = true, action, automation = found.Text,
            prepared = "A card with the current and changed automation is shown. Nothing changes until the person confirms."
        }, new AzmCard("automation-change", new { action, before = found, after = proposed }));
    }
}
