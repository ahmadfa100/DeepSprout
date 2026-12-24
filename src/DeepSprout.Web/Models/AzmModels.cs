using System.ComponentModel.DataAnnotations;

namespace DeepSprout.Web.Models;

// What the browser sends when the person talks to Azm.
public sealed record AzmChatRequest(
    [Required, MaxLength(800)] string Message,
    [MaxLength(40)] string? Page,
    [MaxLength(8)] AzmHistoryItem[]? History,
    AzmClientContext? Client);

public sealed record AzmContextRequest([MaxLength(40)] string? Page, AzmClientContext? Client);

// Earlier turns of the current conversation. They live only in the browser tab (sessionStorage).
public sealed record AzmHistoryItem([Required, MaxLength(12)] string Role, [Required, MaxLength(1200)] string Text);

// Facts only the browser can know. They are labelled "reported by this browser" to the model.
public sealed record AzmClientContext(
    [MaxLength(40)] string? ShieldState,
    [MaxLength(200)] string? ShieldDetail,
    bool ActivityInProgress = false);

// One trusted interface component the browser knows how to draw. Type picks the component;
// Data is built by C# code from validated values, never copied from model text.
public sealed record AzmCard(string Type, object Data);

public sealed record AzmChatResponse(string Reply, AzmCard[] Cards, string[] Tools, string State, double Seconds, string? Model);

// Name: the person's first name, for Azm's welcome. AudioProblem: why voice is off, in plain words.
// EmailReady: SMTP is configured and the person has a verified email address, so Azm notices can be emailed.
public sealed record AzmStatus(bool Enabled, bool SignedIn, bool Individual, bool ModelReady, string? Model,
    bool AudioReady, string? Voice, string? RequestToken, string? Message, string? Person = null, string[]? Voices = null,
    string? Name = null, string? AudioProblem = null, bool EmailReady = false);

public sealed record AzmVoiceInput([MaxLength(60)] string? Voice);

public sealed record AzmSpeakRequest([Required, MaxLength(700)] string Text, [MaxLength(60)] string? Voice = null);

// A personal automation saved in IndividualProfile.PreferencesJson ("azm.automations").
// Kind: "reminder" (a fixed message), "weekly-summary" (counts from saved records) or
// "new-opportunity" (a newly published opportunity that matches Topic).
public sealed record AzmAutomation(Guid Id, string Kind, string Text, string[] Days, string Time, string? Topic,
    bool Paused, DateTime CreatedAtUtc, DateTime? LastCheckedUtc);

public sealed record AzmAutomationInput(
    [Required, MaxLength(20)] string Kind,
    [Required, MaxLength(140)] string Text,
    [Required, MaxLength(7)] string[] Days,
    [Required, MaxLength(5)] string Time,
    [MaxLength(60)] string? Topic);

public sealed record AzmAutomationChange(bool? Paused, [MaxLength(140)] string? Text, [MaxLength(7)] string[]? Days,
    [MaxLength(5)] string? Time);

// Something the person explicitly asked Azm to remember.
public sealed record AzmMemoryItem(Guid Id, string Text, DateTime CreatedAtUtc);

public sealed record AzmMemoryInput([Required, MaxLength(160)] string Text);

// Notification preferences for Azm's proactive messages. Email: also send each Azm notice by email (SMTP).
public sealed record AzmNotifySettings(bool Proactive, string QuietFrom, string QuietTo, int DailyLimit, bool Email = true);

public sealed record AzmInitiativeDraftRequest([Required, MaxLength(1500)] string Instructions);

public sealed record AzmPracticeDraftRequest([Required, MaxLength(20)] string Family, [Range(1, 3)] int Level,
    [Required, MaxLength(200)] string Theme);

// An Admin's edits to a practice draft. Content is the passage (Depth, Listening) or the claim (Reasoning).
public sealed record AzmDraftQuestionEdit([Required, MaxLength(140)] string Prompt, [Required, MaxLength(4)] string[] Options,
    [Range(0, 3)] int Answer, [Required, MaxLength(220)] string Explanation);

public sealed record AzmPracticeDraftEdit([Required, MaxLength(60)] string Title, [MaxLength(1600)] string? Content,
    [Required, MaxLength(4)] AzmDraftQuestionEdit[] Questions);

// Decision: "approve" or "reject".
public sealed record AzmPracticeDraftReview([Required, MaxLength(10)] string Decision, [MaxLength(300)] string? Note);

// A browser's Web Push subscription (PushSubscription.toJSON() in the browser).
public sealed record AzmPushKeys([Required, MaxLength(120)] string P256dh, [Required, MaxLength(40)] string Auth);

public sealed record AzmPushSubscriptionInput([Required, MaxLength(800)] string Endpoint, [Required] AzmPushKeys Keys);

// Identifies this browser's own subscription when it checks or removes it. Reason: "Unsubscribed" or "SignedOut".
public sealed record AzmPushEndpointInput([Required, MaxLength(800)] string Endpoint, [MaxLength(16)] string? Reason);

public sealed record AzmPushDevice(Guid Id, string Label, DateTime CreatedAtUtc, DateTime? LastSuccessAtUtc, bool Current);
