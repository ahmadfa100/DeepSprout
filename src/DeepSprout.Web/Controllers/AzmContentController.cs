using System.Text.Json;
using System.Text.Json.Nodes;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

// Prepares practice content in advance for human review (Platform Admin only), for all four practice families:
//   Depth Practice and Listening & Recall  -> an original passage and four questions written by the local model
//                                             (Listening also gets its audio script read by Piper);
//   Visual Observation & Analysis          -> a scene built from DeepSprout's own designed shape tokens, with
//                                             questions and answers computed from the grid (no image is generated);
//   Reasoning & Digital Judgment           -> a fictional claim, three fictional sources and four evidence questions.
// Each draft is a governance.ContentRelease row with Status "Draft". An Admin can edit it, then approve or reject it.
// Approval only records the review: the live catalog is App_Data/practices.json (an embedded resource), so an
// approved entry is added to it in a normal reviewed code change. Scoring and Garden rules never read these drafts.
[ApiController]
[Authorize]
[Route("api/azm/practice-drafts")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class AzmContentController(DeepSproutV5DbContext db, OllamaClient ollama, AzmAudioClient audio,
    IWebHostEnvironment environment, TimeProvider clock) : ControllerBase
{
    private const string TargetPrefix = "azm-practice-draft:";
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);
    private static readonly string[] Families = ["depth", "listening", "visual-observation", "digital-judgment"];

    private static readonly object QuestionSchema = new
    {
        type = "array", minItems = 4, maxItems = 4,
        items = new
        {
            type = "object",
            properties = new
            {
                prompt = new { type = "string", maxLength = 140 },
                options = new { type = "array", minItems = 4, maxItems = 4, items = new { type = "string", maxLength = 100 } },
                answer = new { type = "integer", minimum = 0, maximum = 3 },
                explanation = new { type = "string", maxLength = 220 }
            },
            required = new[] { "prompt", "options", "answer", "explanation" }
        }
    };

    private static readonly object StorySchema = new
    {
        type = "object",
        properties = new { title = new { type = "string", maxLength = 60 }, passage = new { type = "string", minLength = 500, maxLength = 1300 }, questions = QuestionSchema },
        required = new[] { "title", "passage", "questions" }
    };

    private static readonly object JudgmentSchema = new
    {
        type = "object",
        properties = new
        {
            title = new { type = "string", maxLength = 60 },
            claim = new { type = "string", maxLength = 200 },
            evidence = new
            {
                type = "array", minItems = 3, maxItems = 3,
                items = new
                {
                    type = "object",
                    properties = new { title = new { type = "string", maxLength = 40 }, detail = new { type = "string", maxLength = 40 }, body = new { type = "string", maxLength = 260 } },
                    required = new[] { "title", "detail", "body" }
                }
            },
            questions = QuestionSchema
        },
        required = new[] { "title", "claim", "evidence", "questions" }
    };

    [HttpGet]
    public async Task<IActionResult> List(CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var rows = await db.Set<ContentRelease>().AsNoTracking().Where(row => row.TargetCode.StartsWith(TargetPrefix))
            .OrderByDescending(row => row.CreatedAtUtc).Take(50).ToListAsync(ct);
        return Ok(rows.Select(row => new { row.Id, row.TargetCode, row.Status, row.CreatedAtUtc, payload = JsonNode.Parse(row.PayloadJson) }));
    }

    [HttpGet("{id:long}")]
    public async Task<IActionResult> Read(long id, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var row = await Draft(id, ct);
        return row is null ? NotFound() : Ok(View(row));
    }

    [HttpPost]
    [EnableRateLimiting("azm")]
    [RequestSizeLimit(2_000)]
    public async Task<IActionResult> Create(AzmPracticeDraftRequest input, CancellationToken ct)
    {
        var admin = await PersonalRecords.PlatformAdminId(db, User, ct);
        if (admin is null) return Forbid();
        if (!Families.Contains(input.Family)) return BadRequest("Choose one of the four practice families.");
        var theme = input.Theme.Trim();
        if (theme.Length is < 3 or > 200) return BadRequest("Describe the theme in a few words.");
        if (input.Family == "visual-observation" && input.Level == 3)
            return BadRequest("Level 3 Visual Observation scenes (maps, routes and pattern rules) are designed by hand. Generate level 1 or 2.");

        var code = $"practice-{input.Family}-l{input.Level}-draft-{Guid.NewGuid().ToString("N")[..10]}";
        JsonObject definition;
        int agreement;
        switch (input.Family)
        {
            case "visual-observation":
                // Computed from the grid, so the answer key is correct by construction.
                var scene = AzmVisualScenes.Create(input.Level, theme, Random.Shared.Next());
                definition = Definition(code, input, scene.Title, scene.Questions.Select(q => new DraftQuestion(q.Prompt, q.Options, q.Answer, q.Explanation)).ToArray(),
                    "observation-questions", "Study the full composition first. Continue when you are ready to answer four questions about it.", 3);
                definition["subtitle"] = scene.Subtitle;
                definition["scene"] = JsonSerializer.SerializeToNode(new { columns = scene.Columns, boards = scene.Boards.Select(board => new { label = board.Label, cells = board.Cells }) }, Web);
                agreement = 4;
                break;
            case "digital-judgment":
                // A small local model sometimes breaks a rule; one more attempt usually passes. Still invalid = nothing saved.
                var judgment = await GenerateJudgment(input.Level, theme, ct);
                if (judgment.Error is UnprocessableEntityObjectResult) judgment = await GenerateJudgment(input.Level, theme, ct);
                if (judgment.Error is not null) return judgment.Error;
                definition = Definition(code, input, judgment.Title, judgment.Questions, "evidence-questions",
                    "Open each fictional source, compare what it shows, and support your answer with the available evidence.", 4);
                definition["claim"] = judgment.Claim;
                definition["evidence"] = JsonSerializer.SerializeToNode(judgment.Evidence, Web);
                agreement = await AnswerCheck(JudgmentText(definition), judgment.Questions, ct);
                break;
            default:
                var story = await GenerateStory(input.Family, input.Level, theme, ct);
                if (story.Error is UnprocessableEntityObjectResult) story = await GenerateStory(input.Family, input.Level, theme, ct);
                if (story.Error is not null) return story.Error;
                var words = story.Passage.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length;
                definition = Definition(code, input, story.Title, story.Questions, "choice-questions", input.Family == "depth"
                        ? "Read the complete passage, then answer each question. You may consult the passage."
                        : "Listen once from start to finish without seeking. Pause is allowed; one playback per attempt. Use transcript mode if needed.",
                    Math.Max(2, (int)Math.Ceiling(words / 150.0) + 1));
                definition["content"] = story.Passage;
                if (input.Family == "listening") definition["audioScript"] = story.Passage;
                agreement = await AnswerCheck($"Passage:\n{story.Passage}", story.Questions, ct);
                break;
        }

        string? audioNote = null;
        if (input.Family == "listening")
            audioNote = await SaveAudio(code, definition, ct);
        var now = PersonalRecords.Now(clock);
        var payload = new JsonObject
        {
            ["definition"] = definition,
            ["review"] = new JsonObject
            {
                ["status"] = "PendingHumanReview",
                ["automatedChecks"] = new JsonObject
                {
                    ["structure"] = "passed",
                    ["answerCheck"] = input.Family == "visual-observation" ? "Answers are computed from the scene grid." : $"{agreement} of 4 answers matched the key on an independent check",
                    ["needsAttention"] = agreement < 4
                },
                ["audio"] = audioNote
            },
            ["generatedBy"] = new JsonObject
            {
                ["model"] = input.Family == "visual-observation" ? "DeepSprout scene builder (no AI)" : ollama.ChatModel,
                ["theme"] = theme, ["at"] = now, ["adminPersonId"] = admin
            }
        };
        var row = new ContentRelease { TargetCode = TargetPrefix + code, VersionNo = 1, Status = "Draft", CreatedAtUtc = now, PayloadJson = payload.ToJsonString() };
        db.Add(row);
        await db.SaveChangesAsync(ct);
        AddAudit(admin.Value, row.Id, "AzmPracticeDraftCreated", "Draft", new { code, input.Family, input.Level }, now);
        await db.SaveChangesAsync(ct);
        return Ok(View(row));
    }

    // Edit the wording of a draft before review. The scene of a Visual Observation draft and its answer key are
    // computed, so only its title and explanations can change.
    [HttpPut("{id:long}")]
    [RequestSizeLimit(16_000)]
    public async Task<IActionResult> Edit(long id, AzmPracticeDraftEdit input, CancellationToken ct)
    {
        var admin = await PersonalRecords.PlatformAdminId(db, User, ct);
        if (admin is null) return Forbid();
        var row = await Draft(id, ct);
        if (row is null) return NotFound();
        if (row.Status != "Draft") return Conflict("Only a draft can be edited.");
        var payload = JsonNode.Parse(row.PayloadJson)!.AsObject();
        var definition = payload["definition"]!.AsObject();
        var family = definition["practiceType"]!.GetValue<string>();
        var questions = input.Questions.Select(q => new DraftQuestion(q.Prompt.Trim(), q.Options.Select(option => option.Trim()).ToArray(), q.Answer, q.Explanation.Trim())).ToArray();
        if (family == "visual-observation")
        {
            var locked = definition["questions"]!.AsArray();
            if (questions.Length != locked.Count || questions.Where((q, i) => q.Answer != locked[i]!["answer"]!.GetValue<int>() ||
                    !q.Options.SequenceEqual(locked[i]!["options"]!.AsArray().Select(option => option!.GetValue<string>()))).Any())
                return BadRequest("Visual Observation answers come from the scene and cannot be edited. Change only wording and explanations.");
        }
        var problems = Validate(input.Title, family is "depth" or "listening" ? input.Content ?? "" : null, questions);
        if (family == "digital-judgment" && string.IsNullOrWhiteSpace(input.Content)) problems.Add("The claim cannot be empty.");
        if (problems.Count > 0) return UnprocessableEntity(new { message = "The draft was not saved.", problems });

        definition["title"] = input.Title.Trim();
        if (family is "depth" or "listening") definition["content"] = input.Content!.Trim();
        if (family == "listening") definition["audioScript"] = input.Content!.Trim();
        if (family == "digital-judgment") definition["claim"] = input.Content!.Trim();
        SetQuestions(definition, questions);
        // Edited text has not been reviewed yet, and listening audio no longer matches the script.
        var review = payload["review"]!.AsObject();
        review["status"] = "PendingHumanReview";
        if (family == "listening") review["audio"] = await SaveAudio(definition["id"]!.GetValue<string>(), definition, ct);
        var now = PersonalRecords.Now(clock);
        review["editedAtUtc"] = now;
        row.PayloadJson = payload.ToJsonString();
        AddAudit(admin.Value, row.Id, "AzmPracticeDraftEdited", "Draft", new { questions = questions.Length }, now);
        await db.SaveChangesAsync(ct);
        return Ok(View(row));
    }

    // A human decision. Approve keeps the row as a Draft (it is not live) and records who approved it;
    // reject retires it (Superseded). Neither changes the live catalog, scores or Garden rewards.
    [HttpPost("{id:long}/review")]
    [RequestSizeLimit(2_000)]
    public async Task<IActionResult> Review(long id, AzmPracticeDraftReview input, CancellationToken ct)
    {
        var admin = await PersonalRecords.PlatformAdminId(db, User, ct);
        if (admin is null) return Forbid();
        if (input.Decision is not ("approve" or "reject")) return BadRequest("Choose approve or reject.");
        var row = await Draft(id, ct);
        if (row is null) return NotFound();
        if (row.Status != "Draft") return Conflict("This draft was already rejected.");
        var payload = JsonNode.Parse(row.PayloadJson)!.AsObject();
        var review = payload["review"]!.AsObject();
        if (input.Decision == "approve" && review["automatedChecks"]?["needsAttention"]?.GetValue<bool>() == true && input.Note is not { Length: > 0 })
            return BadRequest("The automated answer check disagreed with the key. Add a note saying you checked every answer.");
        var now = PersonalRecords.Now(clock);
        review["status"] = input.Decision == "approve" ? "Approved" : "Rejected";
        review["reviewedByPersonId"] = admin;
        review["reviewedAtUtc"] = now;
        review["note"] = input.Note?.Trim();
        if (input.Decision == "reject") row.Status = "Superseded";
        row.PayloadJson = payload.ToJsonString();
        AddAudit(admin.Value, row.Id, input.Decision == "approve" ? "AzmPracticeDraftApproved" : "AzmPracticeDraftRejected", row.Status, new { input.Note }, now);
        await db.SaveChangesAsync(ct);
        return Ok(View(row));
    }

    [HttpGet("{id:long}/audio")]
    public async Task<IActionResult> Audio(long id, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var code = await db.Set<ContentRelease>().Where(row => row.Id == id && row.TargetCode.StartsWith(TargetPrefix))
            .Select(row => row.TargetCode).SingleOrDefaultAsync(ct);
        if (code is null) return NotFound();
        var path = Path.Combine(environment.ContentRootPath, "App_Data", "azm-practice-drafts", $"{code[TargetPrefix.Length..]}.wav");
        return System.IO.File.Exists(path) ? PhysicalFile(path, "audio/wav") : NotFound();
    }

    // ---- Generation ---------------------------------------------------------------------------------------

    private sealed record DraftQuestion(string Prompt, string[] Options, int Answer, string Explanation);
    private sealed record Story(string Title, string Passage, DraftQuestion[] Questions, IActionResult? Error);
    private sealed record Source(string Id, string Title, string Detail, string Body);
    private sealed record Judgment(string Title, string Claim, Source[] Evidence, DraftQuestion[] Questions, IActionResult? Error);

    private static string LevelText(int level) => level switch
    {
        1 => "short and concrete, for ages 13 and up",
        2 => "moderately detailed with one cause and effect",
        _ => "richer, with two related ideas and a careful inference"
    };

    private async Task<Story> GenerateStory(string family, int level, string theme, CancellationToken ct)
    {
        var reply = await ollama.Chat([
            new OllamaMessage("system", "You write original practice content for DeepSprout, a calm digital-wellbeing platform for young people. " +
                "Write one ORIGINAL short everyday story (no real people, brands, quotes or copyrighted text), then four multiple-choice questions " +
                "that can be answered only from the story. Each question has four plausible options and exactly one correct answer. " +
                "Each explanation says where in the story the answer is. Explanations must never mention option letters or positions. Return JSON only."),
            new OllamaMessage("user", $"Practice: {(family == "depth" ? "careful reading" : "listening once, then recalling details")}. " +
                $"Difficulty: {LevelText(level)}. Theme: {theme}. About 120 to 190 words.")
        ], null, StorySchema, ct, temperature: 0.7);
        if (reply is null) return new("", "", [], StatusCode(503, "The local AI service is unavailable. No draft was created."));
        try
        {
            var json = JsonDocument.Parse(reply.Message.Content).RootElement;
            var title = json.GetProperty("title").GetString() ?? "";
            var passage = json.GetProperty("passage").GetString() ?? "";
            var questions = ReadQuestions(json);
            var problems = Validate(title, passage, questions);
            return problems.Count > 0
                ? new(title, passage, questions, UnprocessableEntity(new { message = "The generated draft failed validation. Nothing was saved.", problems }))
                : new(title.Trim(), passage.Trim(), questions, null);
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return new("", "", [], UnprocessableEntity("The generated draft was not valid JSON. Nothing was saved."));
        }
    }

    private async Task<Judgment> GenerateJudgment(int level, string theme, CancellationToken ct)
    {
        var difficulty = level switch
        {
            1 => "one clear claim and sources that directly confirm or contradict it",
            2 => "a claim that mixes counts and rates, so the reader must compare numbers carefully",
            _ => "a claim where cause and correlation are easy to confuse and one source limits what can be concluded"
        };
        var reply = await ollama.Chat([
            new OllamaMessage("system", "You write original Reasoning & Digital Judgment practices for DeepSprout, a calm platform for young people. " +
                "Everything is FICTIONAL: a made-up local claim someone shared online, and exactly three short fictional sources (records, notes, " +
                "screenshots described in words). Every source has a short title, a short detail line and a body of one or two full sentences " +
                "(for example a count or a date). Never use real people, brands, organisations, places, news events or health claims. " +
                "Then four multiple-choice questions that can be answered only by comparing the sources. Exactly one option is correct; " +
                "each explanation names the source that supports it. Explanations must never mention option letters or positions. Return JSON only."),
            new OllamaMessage("user", $"Difficulty: {difficulty}. Theme: {theme}.")
        ], null, JudgmentSchema, ct, temperature: 0.7);
        if (reply is null) return new("", "", [], [], StatusCode(503, "The local AI service is unavailable. No draft was created."));
        try
        {
            var json = JsonDocument.Parse(reply.Message.Content).RootElement;
            // Extra sources are dropped (the catalog format has exactly three); fewer than three fails validation below.
            var evidence = json.GetProperty("evidence").EnumerateArray().Take(3).Select((item, index) => new Source($"s{index + 1}",
                (item.GetProperty("title").GetString() ?? "").Trim(), (item.GetProperty("detail").GetString() ?? "").Trim(),
                (item.GetProperty("body").GetString() ?? "").Trim())).ToArray();
            var title = json.GetProperty("title").GetString() ?? "";
            var claim = (json.GetProperty("claim").GetString() ?? "").Trim();
            var questions = ReadQuestions(json);
            var problems = Validate(title, null, questions);
            if (claim.Length is < 10 or > 200) problems.Add("The claim must be 10-200 characters.");
            if (evidence.Length != 3 || evidence.Any(source => source.Title.Length == 0 || source.Body.Length < 10))
                problems.Add("Exactly three sources with a title and a body are required.");
            return problems.Count > 0
                ? new(title, claim, evidence, questions, UnprocessableEntity(new { message = "The generated draft failed validation. Nothing was saved.", problems }))
                : new(title.Trim(), claim, evidence, questions, null);
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return new("", "", [], [], UnprocessableEntity("The generated draft was not valid JSON. Nothing was saved."));
        }
    }

    // Options are shuffled here so correct answers are spread across positions; the key moves with its option,
    // so it stays correct. (Models tend to put the right answer first.)
    private static DraftQuestion[] ReadQuestions(JsonElement json) =>
        json.GetProperty("questions").EnumerateArray().Select(item =>
        {
            var options = item.GetProperty("options").EnumerateArray().Select(option => option.GetString() ?? "").ToArray();
            var answer = item.GetProperty("answer").GetInt32();
            if (options.Length != 4 || answer is < 0 or > 3)
                return new DraftQuestion(item.GetProperty("prompt").GetString() ?? "", options, answer, item.GetProperty("explanation").GetString() ?? "");
            var order = Enumerable.Range(0, 4).OrderBy(_ => Random.Shared.Next()).ToArray();
            return new DraftQuestion(item.GetProperty("prompt").GetString() ?? "", order.Select(index => options[index]).ToArray(),
                Array.IndexOf(order, answer), item.GetProperty("explanation").GetString() ?? "");
        }).ToArray();

    // The same fields the published catalog uses, so an approved draft can be copied into practices.json as it is.
    private static JsonObject Definition(string code, AzmPracticeDraftRequest input, string title, DraftQuestion[] questions,
        string responseMethod, string instructions, int minutes)
    {
        var definition = new JsonObject
        {
            ["id"] = code, ["practiceType"] = input.Family, ["status"] = "Draft", ["version"] = 1, ["contentVersion"] = $"{code}-1",
            ["kind"] = "practice", ["level"] = input.Level, ["title"] = title,
            ["goalTags"] = new JsonArray("reduce-scrolling", "intentional-phone", "focus-objective"),
            ["estimatedMinutes"] = minutes, ["instructions"] = instructions, ["responseMethod"] = responseMethod,
            ["validationVersion"] = responseMethod == "choice-questions" ? "questions-1" : "interactive-questions-1",
            ["accessibilityModes"] = new JsonArray("standard"),
            ["repetition"] = new JsonObject { ["rewardCooldownDays"] = PracticeCatalog.CooldownDays },
            ["rewardPolicyVersion"] = 1
        };
        SetQuestions(definition, questions);
        return definition;
    }

    private static void SetQuestions(JsonObject definition, DraftQuestion[] questions)
    {
        definition["questions"] = JsonSerializer.SerializeToNode(questions.Select(question => new
        {
            prompt = question.Prompt, options = question.Options, answer = question.Answer, explanation = question.Explanation
        }), Web);
    }

    private static List<string> Validate(string? title, string? passage, DraftQuestion[] questions)
    {
        var problems = new List<string>();
        if (string.IsNullOrWhiteSpace(title) || title.Trim().Length > 60) problems.Add("Title must be 1-60 characters.");
        if (passage is not null)
        {
            var words = passage.Split(' ', StringSplitOptions.RemoveEmptyEntries).Length;
            if (words is < 80 or > 240) problems.Add($"Passage has {words} words; expected 80-240.");
        }
        if (questions.Length != 4) { problems.Add("Exactly four questions are required."); return problems; }
        foreach (var (question, index) in questions.Select((question, index) => (question, index)))
        {
            if (string.IsNullOrWhiteSpace(question.Prompt) || question.Prompt.Length > 140) problems.Add($"Question {index + 1} needs a prompt of up to 140 characters.");
            if (question.Options is not { Length: 4 } || question.Options.Any(string.IsNullOrWhiteSpace) ||
                question.Options.Select(option => option.Trim().ToLowerInvariant()).Distinct().Count() != 4)
                problems.Add($"Question {index + 1} needs four different options.");
            if (question.Answer is < 0 or > 3) problems.Add($"Question {index + 1} has no valid answer.");
            if (string.IsNullOrWhiteSpace(question.Explanation)) problems.Add($"Question {index + 1} needs an explanation.");
        }
        if (questions.Select(question => question.Answer).Distinct().Count() == 1) problems.Add("All answers are in the same position.");
        return problems;
    }

    private static string JudgmentText(JsonObject definition) =>
        $"Claim: {definition["claim"]}\n" + string.Join("\n", definition["evidence"]!.AsArray()
            .Select(source => $"Source {source!["id"]} ({source["title"]}, {source["detail"]}): {source["body"]}"));

    // An independent second pass answers each question from the material alone. Disagreement is shown to the reviewer.
    private async Task<int> AnswerCheck(string material, DraftQuestion[] questions, CancellationToken ct)
    {
        var quiz = string.Join("\n", questions.Select((question, index) =>
            $"Q{index + 1}. {question.Prompt}\n" + string.Join("\n", question.Options.Select((option, i) => $"  {i}: {option}"))));
        var reply = await ollama.Chat([
            new OllamaMessage("system", "Answer each question using only the material. Return JSON {\"answers\": [four option numbers]}."),
            new OllamaMessage("user", $"{material}\n\n{quiz}")
        ], null, new { type = "object", properties = new { answers = new { type = "array", items = new { type = "integer" }, minItems = 4, maxItems = 4 } }, required = new[] { "answers" } },
            ct, temperature: 0);
        try
        {
            var answers = JsonDocument.Parse(reply?.Message.Content ?? "{}").RootElement.GetProperty("answers").EnumerateArray().Select(item => item.GetInt32()).ToArray();
            return questions.Where((question, index) => index < answers.Length && answers[index] == question.Answer).Count();
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException)
        {
            return 0;
        }
    }

    // Listening drafts: Piper reads the audio script. The file stays in App_Data for the reviewer.
    private async Task<string> SaveAudio(string code, JsonObject definition, CancellationToken ct)
    {
        var wav = await audio.Speak(definition["audioScript"]!.GetValue<string>(), ct);
        if (wav is null)
        {
            definition.Remove("audio");
            return "Audio service unavailable; generate audio before publishing.";
        }
        var folder = Path.Combine(environment.ContentRootPath, "App_Data", "azm-practice-drafts");
        Directory.CreateDirectory(folder);
        await System.IO.File.WriteAllBytesAsync(Path.Combine(folder, $"{code}.wav"), wav, ct);
        var seconds = Math.Round((wav.Length - 44) / 44100.0, 1); // 22.05 kHz, 16-bit mono
        definition["audio"] = $"assets/practices/{code}.wav";
        definition["audioDurationSeconds"] = seconds;
        return $"Piper audio saved for review ({seconds}s).";
    }

    // ---- Helpers ------------------------------------------------------------------------------------------

    private Task<ContentRelease?> Draft(long id, CancellationToken ct) =>
        db.Set<ContentRelease>().SingleOrDefaultAsync(row => row.Id == id && row.TargetCode.StartsWith(TargetPrefix), ct);

    private static object View(ContentRelease row) => new { row.Id, row.TargetCode, row.Status, payload = JsonNode.Parse(row.PayloadJson) };

    private void AddAudit(long admin, long id, string action, string status, object detail, DateTime now) =>
        db.Add(new AuditEvent { ActorPersonId = admin, ActorCapacity = "Admin", ResourceKind = "governance.ContentRelease", ResourceId = id,
            Action = action, AfterStatus = status, DetailJson = JsonSerializer.Serialize(detail, Web), AtUtc = now, CreatedAtUtc = now });
}
