namespace DeepSprout.Web.Models;

public sealed record OutdoorActivityDraft
{
    public string? Kind { get; init; }
    public string? Title { get; init; }
    public string? Category { get; init; }
    public string? Description { get; init; }
    public string? Objective { get; init; }
    public string? Cover { get; init; }
    public string? CoverAlt { get; init; }
    public string? Venue { get; init; }
    public string? MeetingPoint { get; init; }
    public string? Address { get; init; }
    public string? City { get; init; }
    public string? Country { get; init; }
    public string? Timezone { get; init; }
    public string? Transport { get; init; }
    public string? Accessibility { get; init; }
    public string? Audience { get; init; }
    public int? MinAge { get; init; }
    public int? MaxAge { get; init; }
    public string? Eligibility { get; init; }
    public string? Conditions { get; init; }
    public string? Safety { get; init; }
    public string? Contact { get; init; }
    public string? Consent { get; init; }
    public string? Start { get; init; }
    public string? End { get; init; }
    public string? RegistrationOpen { get; init; }
    public string? RegistrationClose { get; init; }
    public int Capacity { get; init; }
    public bool Waitlist { get; init; }
    public int OfferHours { get; init; } = 24;
    public bool Approval { get; init; }
    public ActivityPrice? Cost { get; init; }
    public ActivityCancellation? CancellationPolicy { get; init; }
    public string? Cancellation { get; init; }
    public ActivityForm? ParticipantForm { get; init; }
    public ActivityScheduleItem[] Sessions { get; init; } = [];
    public string? Completion { get; init; }
    public ActivityCompletion? CompletionRule { get; init; }
}

public sealed record ActivityPrice(string? Type, decimal? Price, string? Currency);
public sealed record ActivityCancellation(string? Mode);
public sealed record ActivityForm(int Version, ActivityQuestion[]? Questions);
public sealed record ActivityQuestion(string? Id, string? Label, string? Type, bool Required, string[]? Options);
public sealed record ActivityCompletion(string? Kind, int Minimum, string? Conditions, string[]? RequiredSessionIds);
public sealed record ActivityScheduleItem(string? Id, string? Title, string? Date, string? Time, string? EndTime,
    string? Venue, string? Format, bool Required, string? Criteria, ActivityCheckIn? CheckInPolicy, string? SupervisorId);
public sealed record ActivityCheckIn(string? Mode, int Before, int After);
