namespace DeepSprout.Web.Models;

public sealed record ShieldReminderSettings(string[]? Sites, int ThresholdSeconds, bool Enabled);
public sealed record ShieldChallengeRequest(Guid InstallationId, bool VerificationConsent);
public sealed record ShieldPairRequest(Guid InstallationId, string? Challenge, string? Credential, string? ExtensionVersion);
public sealed record ShieldUsageRequest(Guid InstallationId, string? Credential, long Sequence,
    DateOnly LocalDate, string? TimeZone, string[]? Sites, Dictionary<string, int>? SiteSeconds, int CoverageSeconds);
public sealed record ShieldUsageEvidence(DateOnly LocalDate, string TimeZone, string[] Sites,
    int ObservedSeconds, int CoverageSeconds);
