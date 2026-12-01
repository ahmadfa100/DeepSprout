using System.Text.Json.Serialization;

namespace DeepSprout.Web.Models;

[JsonConverter(typeof(JsonStringEnumConverter<GuidanceActionType>))]
public enum GuidanceActionType
{
    QuickSetup, HeroReels, PlanPreview, WeeklyReview, ScheduledPractice, ResumePractice, OfflineRoutine,
    PracticeDifficulty, CycleReview, Roadmap, Insights
}

public sealed record GuidanceAction(GuidanceActionType Type, string Title, string Label, string Href, string Reason, string Source);
public sealed record IndividualGuidance(string WordingSource, GuidanceAction? NextAction, string? EmptyMessage,
    [property: JsonIgnore(Condition = JsonIgnoreCondition.WhenWritingDefault)] bool GeminiAvailable = false);

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record GeminiExplanationConsent(bool Consent);

public sealed record GeminiExplanationResult(GuidanceAction? NextAction, string? Explanation, string WordingSource,
    string? Message = null);

internal enum GuidanceReason
{
    SetupIncomplete, StoryPending, FirstPlanNotActive, ContinuationPreview, ReviewOpen, PracticeDue, SavedPracticeDraft,
    RoutineAvailable, NextDifficultyEligible, CycleEnded, CycleReviewed, PlanPaused, ProgressRecorded
}

internal enum GuidanceSource
{
    QuickSetup, RecoveryPlan, WeeklyReview, SavedPracticeAttempt, OfflineRoutine, PracticeProgression, ProgressRecords
}

// External wording receives only these server-assigned categories. Routes and record IDs stay outside it.
internal sealed record GuidanceExplanationRequest(GuidanceActionType ActionType, GuidanceReason Reason,
    GuidanceSource Source, string Language);

internal sealed record GuidanceExplanationResponse(string Text);
