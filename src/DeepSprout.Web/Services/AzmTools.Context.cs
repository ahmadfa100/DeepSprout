using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// What Azm shows when it opens, before anyone types: the one next action that matters most (as a real card)
// and a few suggestions built from the person's own records. Plain queries only; no language model is called,
// so this also works while the local AI service is offline.
public sealed partial class AzmTools
{
    public async Task<AzmContextResult> Context(AzmCaller caller, CancellationToken ct)
    {
        var suggestions = new List<string>();
        AzmCard? next = null;
        if (caller.Individual && caller.Page is not ("student" or "staff" or "institution" or "admin"))
            next = await IndividualContext(caller, suggestions, ct);
        else if (caller.Page == "student" && caller.Student)
        {
            var soon = caller.Now.AddDays(7);
            var task = await (from recipient in db.Set<AssignmentRecipient>().AsNoTracking()
                              join assignment in db.Set<Assignment>() on recipient.AssignmentId equals assignment.Id
                              where recipient.PersonId == caller.PersonId && assignment.Status == "Published" &&
                                    recipient.Status != "Cancelled" && recipient.Status != "Approved" && assignment.DueAtUtc < soon
                              orderby assignment.DueAtUtc
                              select assignment.Title).FirstOrDefaultAsync(ct);
            if (task is not null) suggestions.Add($"Explain my task \"{Shorten(task, 40)}\"");
            suggestions.Add("What is due this week?");
        }
        else if (caller.Page == "staff" && (caller.Coach || caller.Supervisor))
        {
            if (caller.Supervisor) suggestions.Add("Which sessions are missing attendance?");
            suggestions.Add("Draft a factual report for the last 30 days");
            if (caller.Coach) suggestions.Add("Suggest a task from the practice catalog");
            suggestions.Add("Summarise participation in my initiatives");
        }
        else if (caller.Page == "institution" && caller.Representative)
            suggestions.AddRange(["Draft a 4-week hybrid initiative on study focus", "Draft a sign-up form for an outdoor walk",
                "Summarise participation in our initiatives"]);
        else if (caller.Page == "admin" && caller.Admin)
        {
            var open = await db.Set<ContentReport>().CountAsync(report => report.Status != "Resolved", ct);
            if (open > 0) suggestions.Add($"Summarise the {open} open moderation report{(open == 1 ? "" : "s")}");
            suggestions.Add("Draft a level 2 Reasoning & Digital Judgment practice about a school bake sale");
            suggestions.Add("Draft a level 1 Visual Observation practice");
        }
        foreach (var text in PageSuggestions.GetValueOrDefault(caller.Page, []))
            if (suggestions.Count < 4 && !suggestions.Contains(text)) suggestions.Add(text);
        return new AzmContextResult(suggestions.Take(4).ToArray(), next is null ? [] : [next]);
    }

    private static readonly Dictionary<string, string[]> PageSuggestions = new()
    {
        ["home"] = ["What should I do next?", "Remind me to take a walk every evening", "Find something to do offline this week"],
        ["recovery"] = ["Explain my plan", "Can we make next week lighter?", "When is my next Weekly Review?"],
        ["weekly-review"] = ["Let's do my Weekly Review together", "Make next week lighter", "Keep my plan as it is"],
        ["training"] = ["Which practice should I do now?", "How does Listening & Recall work?", "What level am I at?"],
        ["shield"] = ["Is my extension connected?", "Block YouTube for 30 minutes", "Remind me after 45 minutes on social sites"],
        ["garden"] = ["Why did my Garden grow?", "Which tree is closest to growing?"],
        ["insights"] = ["How did this week compare to last week?", "Show my last 28 days"],
        ["explore"] = ["Find something outdoors", "Any online workshops this month?", "What am I registered for?"],
        ["community"] = ["Help me write a post about my week", "Find discussions about focus"],
        ["profile"] = ["What do you remember about me?", "Show my reminders"],
        ["student"] = ["What tasks are due soon?"],
        ["staff"] = ["Summarise participation in my initiatives"],
        ["institution"] = ["Summarise participation in our initiatives"],
        ["admin"] = ["What is waiting in the moderation queue?"]
    };

    private async Task<AzmCard?> IndividualContext(AzmCaller caller, List<string> suggestions, CancellationToken ct)
    {
        AzmCard? next = null;
        var cycle = await CurrentCycle(caller.PersonId, ct);
        if (cycle is { Status: "Active" or "ReviewDue" })
        {
            var today = RecoveryPlanRules.Today(caller.Now, cycle.TimeZoneId);
            var due = await db.Set<ScheduledAction>().AsNoTracking()
                .Where(action => action.CycleId == cycle.Id && action.PersonId == caller.PersonId && action.Status == "Due" &&
                    (action.LocalDate == today || action.ActionKind == "WeeklyReview" && action.LocalDate <= today))
                .Select(action => new { action.ActionKind, action.RoutineId }).ToListAsync(ct);
            // 1. An open (or overdue) Weekly Review is the most important next step: show the review itself.
            if (due.Any(action => action.ActionKind == "WeeklyReview"))
            {
                var review = await WeeklyReview(caller, default, ct);
                if (review.Card?.Type == "weekly-review")
                {
                    next = review.Card;
                    suggestions.Add("Let's do my Weekly Review together");
                }
            }
            // 2. Otherwise today's plan practice, as a Start card.
            if (next is null && due.Any(action => action.ActionKind == "Practice"))
            {
                var practice = await StartPractice(caller, default, ct);
                if (practice.Card?.Type == "practice-start")
                {
                    next = practice.Card;
                    suggestions.Add("Start today's practice");
                }
            }
            // A routine is self-reported: Azm only suggests the words; the person says it themselves.
            var routineIds = due.Where(action => action.ActionKind == "Routine" && action.RoutineId != null).Select(action => action.RoutineId!.Value).ToList();
            if (routineIds.Count > 0)
            {
                var routine = await db.Set<OfflineRoutine>().AsNoTracking().Where(row => routineIds.Contains(row.Id) && row.Status == "Active")
                    .Select(row => row.Title).FirstOrDefaultAsync(ct);
                if (routine is not null) suggestions.Add($"I did my {Shorten(routine, 30).ToLowerInvariant()} today");
            }
        }
        var since = caller.Now.AddDays(-3);
        if (await db.Set<PracticeAttempt>().AnyAsync(row => row.PersonId == caller.PersonId && row.Status == "Completed" && row.EndedAtUtc > since, ct))
            suggestions.Add("Explain my last practice");
        if (await db.Set<SessionRegistration>().AnyAsync(row => row.PersonId == caller.PersonId && row.Status == "Confirmed", ct) && caller.Page is "home" or "explore")
            suggestions.Add("When is my next session?");
        return next;
    }

    private static string Shorten(string text, int max) => text.Length <= max ? text : text[..(max - 1)].TrimEnd() + "…";
}

public sealed record AzmContextResult(string[] Suggestions, AzmCard[] Cards);
