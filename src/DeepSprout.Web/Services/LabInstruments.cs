using System.Security.Cryptography;
using System.Text;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;

namespace DeepSprout.Web.Services;

public sealed class LabInstruments
{
    // This reference identifies the exact existing player content. Publishing the matching row is a separate decision.
    private const string ContentPath = "src/pages/member/lab/assessment-data.js";
    private const string ContentHash = "493dba1af3153e1fa650ef124b2f228f07320ccfe8c9bb60ac5c60b0c2dd97b4";
    private const string ContentRef = "sha256:" + ContentHash;
    private readonly bool contentMatches;

    public LabInstruments(IWebHostEnvironment environment)
    {
        var path = Path.Combine(environment.WebRootPath, ContentPath);
        if (!File.Exists(path)) return;
        var source = File.ReadAllText(path).Replace("\r\n", "\n");
        contentMatches = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(source)))
            .Equals(ContentHash, StringComparison.OrdinalIgnoreCase);
    }

    internal sealed record Definition(string Slug, string Code, string Protocol, string Scoring,
        int Items = 0, int Trials = 0, int StimulusMs = 0, int MinimumGapMs = 0);

    internal static readonly Definition[] Definitions =
    [
        new("digital-habits", "DigitalHabits", "DH-protocol-1", "DH-sum-1", Items: 8),
        new("sustained-attention", "SustainedAttention", "SA-uninterrupted-2", "SA-hits-1", Trials: 24, StimulusMs: 1100, MinimumGapMs: 1400),
        new("inhibitory-control", "InhibitoryControl", "IC-uninterrupted-2", "IC-withhold-1", Trials: 40, StimulusMs: 850, MinimumGapMs: 700),
        new("depth-challenge", "DepthChallenge", "DC-continuous-1", "DC-five-questions-1", Items: 5)
    ];

    internal bool Supports(Definition definition, InstrumentVersion version, DateTime now) =>
        contentMatches && version.InstrumentCode == definition.Code && version.VersionNo == 1 &&
        version.ProtocolVersion == definition.Protocol && version.ScoringVersion == definition.Scoring &&
        version.ContentRef == ContentRef && version.ContentJson is null &&
        version.Status is "Published" or "Retired" && version.PublishedAtUtc is { } published && published <= now;

    internal static bool Resumable(Definition definition) => definition.Code == "DigitalHabits";

    internal static LabProgress NewProgress(Definition definition, LabStart input)
    {
        var signals = definition.Trials == 0 ? null : Enumerable.Range(0, definition.Trials).Select(index =>
            definition.Code == "InhibitoryControl" && index >= 2 && RandomNumberGenerator.GetInt32(100) < 28
                ? "nogo" : "go").ToArray();
        return new(Signals: signals, RequestId: input.RequestId, Presentation: input.Presentation);
    }

    internal static bool TryProgress(Definition definition, LabProgress previous, LabResponses input,
        TimeSpan elapsed, bool final, out LabProgress updated)
    {
        updated = previous;
        if (definition.Trials > 0)
        {
            if (input.Answers is not null || input.ReadingSeconds is not null ||
                input.Trials is not { } trials || previous.Signals?.Length != definition.Trials ||
                trials.Length > definition.Trials || (final && trials.Length != definition.Trials) ||
                !(previous.Trials ?? []).SequenceEqual(trials.Take(previous.Trials?.Length ?? 0)))
                return false;

            // Browser events are claims. Reject timings that cannot fit even the shortest permitted task.
            long minimumMs = 3600;
            foreach (var trial in trials)
            {
                if (trial?.Responded is not bool responded || trial.EarlyResponses is null or < 0 ||
                    (responded ? trial.LatencyMs is null or < 0 || trial.LatencyMs > definition.StimulusMs ||
                        trial.InputMethod is not ("keyboard" or "pointer") : trial.LatencyMs is not null || trial.InputMethod is not null))
                    return false;
                minimumMs += definition.MinimumGapMs + (responded ? trial.LatencyMs!.Value + 420 : definition.StimulusMs);
            }
            if (!final && trials.LastOrDefault()?.Responded == true) minimumMs -= 420;
            if (elapsed.TotalMilliseconds < minimumMs) return false;
            updated = previous with { Trials = trials };
            return true;
        }

        var selfReport = Resumable(definition);
        if (input.Trials is not null || input.Answers is not { } answers || answers.Length != definition.Items ||
            answers.Any(value => value < 0 || value > (selfReport ? 4 : 3)) ||
            (final && answers.Any(value => value is null)))
            return false;

        if (selfReport)
        {
            if (input.ReadingSeconds is not null ||
                previous.Answers?.Where((value, index) => value.HasValue && !answers[index].HasValue).Any() == true)
                return false;
        }
        else
        {
            if (input.ReadingSeconds is not int seconds || seconds < 0 || seconds > Math.Floor(elapsed.TotalSeconds + .5) ||
                (previous.ReadingSeconds.HasValue && previous.ReadingSeconds != seconds) ||
                answers.SkipWhile(value => value.HasValue).Any(value => value.HasValue))
                return false;
            // The player allows changing the current answer. Past questions cannot be changed or undone.
            var oldAnswers = previous.Answers ?? [];
            var answered = oldAnswers.Count(value => value.HasValue);
            if (!oldAnswers.Take(Math.Max(0, answered - 1)).SequenceEqual(answers.Take(Math.Max(0, answered - 1))) ||
                answers.Count(value => value.HasValue) < answered) return false;
        }

        updated = previous with { Answers = answers, ReadingSeconds = input.ReadingSeconds };
        return true;
    }

    internal static (decimal? Primary, LabScore Score, string Validity) Score(Definition definition, LabProgress progress)
    {
        if (Resumable(definition))
        {
            var answers = progress.Answers!;
            return (answers.Sum(value => value!.Value), new("SelfReported",
                [new("itemsAnswered", answers.Length), new("oftenOrMore", answers.Count(value => value >= 3))]), "Complete");
        }

        if (definition.Code == "DepthChallenge")
        {
            int[] key = [0, 1, 2, 2, 0];
            var correct = progress.Answers!.Where((value, index) => value == key[index]).Count();
            return (correct, new("Comprehension",
                [new("questionsCorrect", correct), new("questionsTotal", key.Length), new("readingSeconds", progress.ReadingSeconds!.Value)]), "Complete");
        }

        var trials = progress.Trials!;
        var go = trials.Where((_, index) => progress.Signals![index] == "go").ToArray();
        var noGo = trials.Where((_, index) => progress.Signals![index] == "nogo").ToArray();
        var hits = go.Where(trial => trial.Responded == true).Select(trial => trial.LatencyMs!.Value).ToArray();
        var early = trials.Sum(trial => (long)trial.EarlyResponses!.Value);
        var commissions = noGo.Count(trial => trial.Responded == true);
        var metrics = new List<LabMetric>
        {
            new("hits", hits.Length), new("targets", go.Length), new("omissions", go.Length - hits.Length),
            new("earlyResponses", early)
        };
        if (definition.Code == "InhibitoryControl")
        {
            metrics.Add(new("commissions", commissions));
            metrics.Add(new("holdSignals", noGo.Length));
        }
        if (hits.Length > 0)
        {
            var mean = Round(hits.Average());
            metrics.Add(new("meanReactionMs", mean));
            if (hits.Length > 1 && definition.Code == "SustainedAttention")
                metrics.Add(new("reactionSpreadMs", Round(Math.Sqrt(hits.Average(hit => Math.Pow(hit - (double)mean, 2))))));
        }
        var validity = early > Math.Max(3, trials.Length * .2) ? "ExcessEarlyResponses" :
            definition.Code == "InhibitoryControl" && noGo.Length == 0 ? "NoHoldSignals" : "Complete";
        decimal? primary = validity != "Complete" ? null : definition.Code == "SustainedAttention"
            ? Round(100.0 * hits.Length / go.Length)
            : Round(100.0 * (noGo.Length - commissions) / noGo.Length);
        return (primary, new("BrowserObserved", metrics.ToArray()), validity);
    }

    private static decimal Round(double value) => (decimal)Math.Round(value, MidpointRounding.AwayFromZero);
}
