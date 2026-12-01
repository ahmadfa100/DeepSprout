using System.Text.Json.Serialization;

namespace DeepSprout.Web.Models;

[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record LabStart(string? Assessment, string? Kind, long InstrumentVersionId, Guid RequestId, string? Presentation);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record LabChange(byte[]? RowVersion, LabResponses? Responses);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record LabTrial(bool? Responded, int? LatencyMs, int? EarlyResponses, string? InputMethod);
[JsonUnmappedMemberHandling(JsonUnmappedMemberHandling.Disallow)]
public sealed record LabResponses(int?[]? Answers, int? ReadingSeconds, LabTrial[]? Trials);
public sealed record LabProgress(int?[]? Answers = null, int? ReadingSeconds = null, LabTrial[]? Trials = null,
    string[]? Signals = null, Guid? RequestId = null, string? Presentation = null);

public sealed record LabMetric(string Metric, decimal? Value, bool Comparable = false);
public sealed record LabScore(string Evidence, LabMetric[] Metrics);
public sealed record LabVersion(long Id, int VersionNo, string ProtocolVersion, string ScoringVersion,
    string? ComparabilityGroup, string PublicationStatus);
public sealed record LabResult(Guid Id, string Assessment, string Title, string Kind, string Status,
    DateTime StartedAtUtc, DateTime? LastSavedAtUtc, DateTime? FinishedAtUtc, string? ValidityCode, bool IsLate,
    string? WindowKey, LabVersion Instrument, string? ScoringVersion, decimal? PrimaryScore, LabScore? Score);
public sealed record LabDraft(Guid Id, long InstrumentVersionId, byte[] RowVersion, bool CanResume);
public sealed record LabAvailability(string Assessment, LabVersion? Instrument, bool BaselineAvailable,
    LabDraft? BaselineDraft, LabDraft? PracticeDraft, LabResult? Latest, LabResult? Baseline);
public sealed record LabCatalog(string RequestToken, LabAvailability[] Assessments);
public sealed record LabRun(LabResult Attempt, byte[] RowVersion, LabProgress? Progress);
public sealed record LabHistory(LabResult[] Attempts, bool HasMore);
