using System.Net;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

public sealed partial class RecoveryPlanController
{
    private const string MemberPath = "/src/pages/member/";
    private const string RoadmapPath = MemberPath + "recovery-plan/recovery-plan.html#recovery-control";
    private const string ActivitiesPath = MemberPath + "training/training.html";
    private const string RuleBasedGuidance = "Rule-based guidance";
    private sealed record GuidanceSelection(GuidanceAction Action, GuidanceExplanationRequest Facts);

    [HttpGet("/api/guidance")]
    public async Task<ActionResult<IndividualGuidance>> ReadGuidance([FromServices] GeminiGuidanceService gemini, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var (hasProfile, selection) = await LoadGuidance(personId, ct);
        if (!hasProfile) return NotFound();
        return new IndividualGuidance(RuleBasedGuidance, selection?.Action,
            selection is null ? "There is no available next action to suggest right now." : null,
            selection is not null && await GeminiAllowed(gemini, personId, ct));
    }

    [HttpPost("/api/guidance/gemini-explanation")]
    [ValidateAntiForgeryToken]
    [RequestSizeLimit(256)]
    public async Task<ActionResult<GeminiExplanationResult>> ExplainWithGemini(GeminiExplanationConsent input,
        [FromServices] GeminiGuidanceService gemini, CancellationToken ct)
    {
        if (!input.Consent) return BadRequest("Confirm this individual Gemini request.");
        if (await PersonalRecords.PersonId(db, User, ct) is not { } personId) return Unauthorized();
        var (hasProfile, selection) = await LoadGuidance(personId, ct);
        if (!hasProfile) return NotFound();
        if (selection is null || !await GeminiAllowed(gemini, personId, ct))
            return Fallback(selection, "Gemini is unavailable here. Rule-based guidance is available.");
        if (!gemini.TryTakeRequest(personId))
            return Fallback(selection, "You reached today's local Gemini request limit. Rule-based guidance is available.");

        // The SQL read transaction has closed before the outbound call.
        var (explanation, _) = await gemini.Explain(selection.Facts, ct);
        return explanation is null
            ? Fallback(selection, "Gemini did not return an available explanation. Rule-based guidance is shown.")
            : new GeminiExplanationResult(selection.Action, explanation.Text, "Gemini-assisted explanation");
    }

    private static GeminiExplanationResult Fallback(GuidanceSelection? selection, string message) =>
        new(selection?.Action, selection?.Action.Reason, RuleBasedGuidance, message);

    private async Task<bool> GeminiAllowed(GeminiGuidanceService gemini, long personId, CancellationToken ct)
    {
        if (!gemini.TryGetDemoSubject(out var subject) || Request.Host.Host is not ("127.0.0.1" or "localhost" or "[::1]") ||
            HttpContext.Connection.RemoteIpAddress is not { } address || !IPAddress.IsLoopback(address))
            return false;
        return await db.Set<Person>().AnyAsync(person => person.Id == personId && person.PublicId == subject &&
            person.Status == "Active" && person.IndividualEnabledAtUtc != null, ct);
    }

    private async Task<(bool HasProfile, GuidanceSelection? Selection)> LoadGuidance(long personId, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var profile = await PersonalRecords.Lock(db, personId, ct);
        if (profile is null) return (false, null);

        var cycles = await db.Set<RecoveryCycle>().AsNoTracking().Where(item => item.PersonId == personId)
            .OrderByDescending(item => item.CycleNo).ToListAsync(ct);
        var cycle = CurrentCycle(cycles);
        var selection = await NextGuidance(profile, cycle, PersonalRecords.Now(clock), ct);
        await transaction.CommitAsync(ct);
        return (true, selection);
    }

    private async Task<GuidanceSelection?> NextGuidance(IndividualProfile profile, RecoveryCycle? cycle, DateTime now,
        CancellationToken ct)
    {
        if (cycle is null || cycle.Status is "Draft" or "Preview")
        {
            if (OnboardingController.CompletedAnswers(profile) is null)
                return Guidance(GuidanceActionType.QuickSetup, GuidanceReason.SetupIncomplete, GuidanceSource.QuickSetup,
                    "Answer six quick questions", "Start your journey", PersonalRecords.OnboardingPath);
            if (profile.OnboardingStage == "Story")
                return Guidance(GuidanceActionType.HeroReels, GuidanceReason.StoryPending, GuidanceSource.QuickSetup,
                    "Your introduction", "Open HeroReels", "/hero-reels-lab.html?flow=onboarding");

            return Guidance(GuidanceActionType.PlanPreview,
                cycle?.CycleNo > 1 ? GuidanceReason.ContinuationPreview : GuidanceReason.FirstPlanNotActive,
                GuidanceSource.RecoveryPlan, cycle?.CycleNo > 1 ? "Your next cycle preview" : "Your Week 1 proposal",
                "Review my plan preview", MemberPath + "onboarding/starting-point.html");
        }

        var today = RecoveryPlanRules.Today(now, cycle.TimeZoneId);
        if (cycle.Status == "Ended" || HasCycleEnded(cycle, today))
            return Guidance(GuidanceActionType.CycleReview, GuidanceReason.CycleEnded, GuidanceSource.RecoveryPlan,
                "Review your completed cycle window", "Review my cycle", RoadmapPath);
        if (cycle.Status == "Reviewed")
            return Guidance(GuidanceActionType.Roadmap, GuidanceReason.CycleReviewed, GuidanceSource.RecoveryPlan,
                "Your cycle review is saved", "Open my Roadmap", RoadmapPath);
        if (cycle.Status == "Paused")
            return Guidance(GuidanceActionType.Roadmap, GuidanceReason.PlanPaused, GuidanceSource.RecoveryPlan,
                "Your plan is paused", "Open my Roadmap", RoadmapPath);

        RecoverySavedAction[] actions = [];
        WeeklyReview[] reviews = [];
        if (cycle.Status is "Active" or "ReviewDue" && cycle.ActivatedAtUtc.HasValue)
        {
            actions = await SavedActions(cycle, today, ct);
            reviews = await db.Set<WeeklyReview>().AsNoTracking().Where(item => item.CycleId == cycle.Id).ToArrayAsync(ct);
            var accepted = await AcceptedPlan(cycle.Id, ct);
            var plan = RecoveryPlanRules.Read(accepted?.PlanJson);
            if (plan is not null)
            {
                var windows = await ReviewWindows(cycle, plan, actions, reviews, today, ct, includeBrowser: false);
                var review = windows.LastOrDefault(item => IsOpenReview(item.Status));
                if (review is not null)
                    return Guidance(GuidanceActionType.WeeklyReview, GuidanceReason.ReviewOpen, GuidanceSource.WeeklyReview,
                        $"Week {review.Week} review", "Open Weekly Review",
                        MemberPath + $"weekly-review/weekly-review.html?week={review.Week}");
            }
            var practice = actions.Where(item => item.Kind == "Practice" && item.ScoreSupported &&
                    item.CompletedAttemptId is null && PracticeCatalog.ScheduledPracticeAvailable(cycle, item.Date, item.Status, today) &&
                    item.ActivityCode is not null && PracticeSession(item.ActivityType) is not null)
                .OrderByDescending(item => item.Draft is not null).FirstOrDefault();
            if (practice is not null)
            {
                var path = ActivitiesPath + $"?session={PracticeSession(practice.ActivityType)}&practice={Uri.EscapeDataString(practice.ActivityCode!)}";
                return practice.Draft is null
                    ? Guidance(GuidanceActionType.ScheduledPractice, GuidanceReason.PracticeDue, GuidanceSource.RecoveryPlan,
                        "Today's scheduled practice", "Open scheduled practice", path)
                    : Guidance(GuidanceActionType.ResumePractice, GuidanceReason.SavedPracticeDraft, GuidanceSource.SavedPracticeAttempt,
                        "Continue your scheduled practice", "Resume scheduled practice", path);
            }
            if (cycle.Status == "Active")
            {
                var levels = await catalog.Levels(profile.PersonId, await catalog.History(profile.PersonId, ct), ct);
                if (levels.Any(item => item.Value.Eligible && PracticeSession(item.Key) is not null))
                    return Guidance(GuidanceActionType.PracticeDifficulty, GuidanceReason.NextDifficultyEligible, GuidanceSource.PracticeProgression,
                        "A new practice difficulty is available", "Review practice difficulty", ActivitiesPath + "#training-types");
            }
        }

        if (await db.Set<OfflineRoutine>().AnyAsync(item => item.PersonId == profile.PersonId && item.Status == "Active", ct))
            return Guidance(GuidanceActionType.OfflineRoutine, GuidanceReason.RoutineAvailable, GuidanceSource.OfflineRoutine,
                "Your offline routine", "Open Offline Routine", ActivitiesPath + "#offline-routine");
        if (actions.Any(item => item.Result is not null) || reviews.Any(item => item.DecisionCode != "AutoContinued"))
            return Guidance(GuidanceActionType.Insights, GuidanceReason.ProgressRecorded, GuidanceSource.ProgressRecords,
                "Review your recorded progress", "Open Insights", MemberPath + "insights/insights.html#glance");
        return null;
    }

    private static string? PracticeSession(string? type) => type switch
    {
        "depth" => "depth", "listening" => "listening", "visual-observation" => "visual", "digital-judgment" => "judgment",
        _ => null
    };

    private static GuidanceSelection Guidance(GuidanceActionType type, GuidanceReason reason, GuidanceSource source,
        string title, string label, string href)
    {
        var facts = new GuidanceExplanationRequest(type, reason, source, "en");
        var explanation = ExplainGuidance(facts);
        var sourceLabel = source switch
        {
            GuidanceSource.QuickSetup => "Quick Setup",
            GuidanceSource.RecoveryPlan => "Recovery Plan",
            GuidanceSource.WeeklyReview => "Recovery Plan review window",
            GuidanceSource.SavedPracticeAttempt => "Recovery Plan and saved practice attempt",
            GuidanceSource.OfflineRoutine => "Saved offline routine",
            GuidanceSource.PracticeProgression => "Meaningful Practice progression rules",
            GuidanceSource.ProgressRecords => "Saved practice and review records",
            _ => throw new ArgumentOutOfRangeException(nameof(source))
        };
        return new GuidanceSelection(new GuidanceAction(type, title, label, href, explanation.Text, sourceLabel), facts);
    }

    private static GuidanceExplanationResponse ExplainGuidance(GuidanceExplanationRequest request) =>
        new(request.Reason switch
        {
            GuidanceReason.SetupIncomplete => "Quick Setup is incomplete. Your answers help put together your first Week 1 proposal.",
            GuidanceReason.StoryPending => "Your six answers are saved. You can watch or skip the short story before continuing to Home.",
            GuidanceReason.FirstPlanNotActive => "Your six answers are saved. Review your Week 1 proposal when you are ready. The plan starts only when you activate it.",
            GuidanceReason.ContinuationPreview => "Review the saved preview before you choose whether to start your next cycle.",
            GuidanceReason.ReviewOpen => "Your saved plan has an open review window. You can review this week's records and choose what to do next.",
            GuidanceReason.PracticeDue => "Your active plan has a practice scheduled for today.",
            GuidanceReason.SavedPracticeDraft => "You have an unfinished attempt saved for a practice scheduled today.",
            GuidanceReason.RoutineAvailable => "You have an active routine. Any check-in you choose to record is self-reported.",
            GuidanceReason.NextDifficultyEligible => "Your saved practice evidence meets the requirements for a next level. Choosing it is up to you.",
            GuidanceReason.CycleEnded => "Your cycle's scheduled dates have ended. The Roadmap shows the records available for your final review.",
            GuidanceReason.CycleReviewed => "Your final review is already saved. Open the Roadmap to see the available continuation choices.",
            GuidanceReason.PlanPaused => "Your saved plan is paused. Open the Roadmap to see its current status.",
            GuidanceReason.ProgressRecorded => "You have saved practice or review records to look back on.",
            _ => throw new ArgumentOutOfRangeException(nameof(request))
        });
}
