using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.Caching.Memory;

namespace DeepSprout.Web.Services;

// Who is asking and from where. Built by AzmController from the signed-in session, never from model text.
public sealed record AzmCaller(long PersonId, string FirstName, bool Individual, bool Admin, bool Representative,
    bool Coach, bool Supervisor, bool Student, string Page, AzmClientContext? Client, HttpContext Http,
    DateTime Now, DateOnly Today);

// What one tool returns: compact facts for the model, and optionally a card for the browser.
public sealed record AzmToolResult(object Facts, AzmCard? Card = null);

// The catalog of functions Azm may call. Every tool:
//  - acts only for the signed-in person (there is no "user id" parameter to fill in),
//  - validates its arguments in C#,
//  - reads through the same queries or API actions the pages use,
//  - never writes. Changes are returned as cards the person confirms; the browser then calls the
//    existing authoritative endpoint (for example the Weekly Review confirm action) and shows its real result.
public sealed partial class AzmTools(DeepSproutV5DbContext db, PracticeCatalog catalog, OllamaClient ollama,
    IMemoryCache cache, ILogger<AzmTools> logger)
{
    private static readonly JsonSerializerOptions Web = new(JsonSerializerDefaults.Web);

    internal static readonly Dictionary<string, (string Label, string Path)> Pages = new()
    {
        ["home"] = ("Home", "/"),
        ["roadmap"] = ("Roadmap", "/member/recovery-plan"),
        ["adjust"] = ("Adjust your plan", "/member/recovery-plan#adjust"),
        ["weekly-review"] = ("Weekly Review", "/member/weekly-review"),
        ["activities"] = ("Activities", "/member/activities"),
        ["shield"] = ("Digital Shield", "/member/shield"),
        ["garden"] = ("Garden", "/garden"),
        ["insights"] = ("Insights", "/member/insights"),
        ["explore"] = ("Explore", "/member/explore"),
        ["my-registrations"] = ("My registrations", "/member/explore#my-registrations"),
        ["community"] = ("Community", "/member/community"),
        ["profile"] = ("Profile & settings", "/member/profile")
    };

    internal static readonly Dictionary<string, string> Families = new()
    {
        ["depth"] = "Depth Practice",
        ["listening"] = "Listening & Recall",
        ["visual-observation"] = "Visual Observation & Analysis",
        ["digital-judgment"] = "Reasoning & Digital Judgment"
    };

    private static readonly Dictionary<string, string> TrainingKeys = new()
    {
        ["depth"] = "depth", ["listening"] = "listening", ["visual-observation"] = "visual", ["digital-judgment"] = "judgment"
    };

    // Sites the Digital Shield extension supports (the same list as ShieldController).
    internal static readonly Dictionary<string, string> ShieldSites = new()
    {
        ["instagram"] = "instagram.com", ["youtube"] = "youtube.com", ["tiktok"] = "tiktok.com", ["facebook"] = "facebook.com",
        ["x"] = "x.com", ["twitter"] = "x.com", ["reddit"] = "reddit.com", ["snapchat"] = "snapchat.com",
        ["netflix"] = "netflix.com", ["twitch"] = "twitch.tv", ["pinterest"] = "pinterest.com"
    };

    // Tool definitions in the JSON-schema shape Ollama's function calling expects. Only tools that fit the
    // caller's workspace are offered, so a Student never sees Recovery tools and an Individual never sees staff tools.
    public static object[] Definitions(AzmCaller caller)
    {
        var tools = new List<object>();
        // Each workspace gets its own tools: personal tools and member page links stay in the personal pages,
        // so a Representative or Coach at work never gets (or leaks) personal Recovery actions there.
        var personalPage = caller.Page is not ("student" or "staff" or "institution" or "admin");
        if (caller.Individual && personalPage)
        {
            tools.Add(Tool("get_today", "The person's next meaningful steps today: due plan actions, an open Weekly Review, upcoming registered sessions. Use for 'what should I do', 'what's next', 'what is due'."));
            tools.Add(Tool("get_recovery_plan", "The person's current Recovery Plan (Roadmap): status, goal, week, practice days, minutes per practice and this week's actions with their status."));
            tools.Add(Tool("get_activities", "Practices the person can open now, their activity level in each of the four practice families, and short instructions for each family."));
            tools.Add(Tool("get_garden", "The recorded achievements that grew the person's Garden, with their evidence source."));
            tools.Add(Tool("get_insights", "Recorded evidence for a period, labelled by source: plan practices, self-reported offline routine days, weekly reviews and browser-measured usage. Use for progress questions and comparisons.",
                Props(("period", Enum("this-week", "last-week", "this-cycle", "last-28-days")), ("compare_to_previous", Bool())), "period"));
            tools.Add(Tool("get_shield_status", "Digital Shield status: whether the browser extension is connected (as reported by this browser), the saved usage reminder and browser-usage records."));
            tools.Add(Tool("get_my_registrations", "The person's own initiative session registrations and outdoor activity bookings."));
            tools.Add(Tool("weekly_review", "Do the Weekly Review together, or change the plan: shows the review questions with the person's real current plan, then preview and confirm. Use for 'do my weekly review', 'make it lighter/harder', fewer or more practice days, other minutes or another practice. Pass what the person said; leave the rest empty.",
                Props(("feeling", Enum("too-light", "about-right", "a-stretch", "too-much")), ("practice_days", Int(1, 5)),
                    ("minutes", IntEnum(5, 10, 15, 20)), ("practice", Enum(Families.Keys.ToArray())))));
            tools.Add(Tool("reschedule_activity", "The person wants to move a plan practice or activity to another day or time. Explains what is possible and offers the right alternative."));
            tools.Add(Tool("start_practice", "Open a practice for the person to start now: today's plan practice first, otherwise an eligible one at their level. Use for 'start a practice', 'let's practise', 'open my practice'.",
                Props(("practice", Enum(Families.Keys.ToArray())))));
            tools.Add(Tool("review_practice", "Go over a FINISHED practice with the person: their answers, the correct answers and explanations. Use for 'why did I get that wrong', 'explain my last practice'.",
                Props(("practice_title", Str("Optional title of the practice")))));
            tools.Add(Tool("check_in_routine", "Record today's offline routine as done or skipped, after the person says they did (or skipped) it. They confirm it; it is saved as self-reported.",
                Props(("routine", Str("Routine name, if said")), ("status", Enum("done", "skipped"))), "status"));
            tools.Add(Tool("propose_routine_change", "Change an offline routine's days or minutes, or pause/resume it. Shows before and after for confirmation.",
                Props(("routine", Str()), ("days", new { type = "array", items = Enum(AzmPreferences.DayCodes) }), ("minutes", Int(1, 120)),
                    ("action", Enum("change", "pause", "resume")))));
            tools.Add(Tool("prepare_registration", "Prepare registering for a session, booking an outdoor activity or applying to an initiative the person named (by title, usually from search results). Shows the real terms; the person confirms or completes the form themselves.",
                Props(("title", Str()), ("kind", Enum("initiative", "session", "outdoor"))), "title"));
            tools.Add(Tool("propose_protection_session", "Prepare a manual website protection session in the Digital Shield browser extension, for the person to confirm. Blocks the chosen sites in this browser only.",
                Props(("sites", Sites()), ("minutes", Int(1, 120))), "sites", "minutes"));
            tools.Add(Tool("propose_usage_reminder", "Prepare the shared website usage reminder in the Digital Shield extension: a gentle notice after the chosen sites together reach a daily number of minutes.",
                Props(("sites", Sites()), ("minutes", Int(1, 240))), "sites", "minutes"));
            tools.Add(Tool("propose_automation", "Prepare a NEW scheduled automation for the person to confirm (never for changing an existing one: use change_automation). Use for a new recurring request: reminders ('remind me to walk every Monday at 7'), a weekly summary of their records ('give me a weekly summary on Friday'), or an alert when new matching opportunities are published.",
                Props(("kind", Enum("reminder", "weekly-summary", "new-opportunity")), ("text", Str("Short reminder text")),
                    ("days", new { type = "array", items = Enum(AzmPreferences.DayCodes) }), ("time", Str("24-hour time HH:MM")),
                    ("topic", Str("For new-opportunity: what to watch for, e.g. 'hiking' or 'photography'"))), "kind", "days", "time"));
            tools.Add(Tool("list_automations", "The person's saved Azm automations and reminders."));
            tools.Add(Tool("change_automation", "Change an automation or reminder the person ALREADY has: move it to another time or days, change its text, pause, resume or delete it. Use for 'move my walk reminder to 8pm', 'pause my reminder', 'delete my alert'.",
                Props(("which", Str("Words from the reminder or its topic")), ("action", Enum("edit", "pause", "resume", "delete")),
                    ("text", Str()), ("days", new { type = "array", items = Enum(AzmPreferences.DayCodes) }), ("time", Str("24-hour time HH:MM"))), "action"));
            tools.Add(Tool("remember_preference", "Prepare something the person explicitly asked Azm to remember (an interest, a preferred time). The person confirms it before it is saved.",
                Props(("fact", Str("The preference in a short sentence"))), "fact"));
            tools.Add(Tool("draft_community_post", "Draft a Community post for the person to edit. It is never published automatically.",
                Props(("topic", Str()), ("category", Enum("progress", "tips", "questions", "wins"))), "topic"));
            tools.Add(Tool("find_discussions", "Find existing published Community posts about a topic.", Props(("topic", Str())), "topic"));
        }
        // Staff, Representatives and Admins ask about their own work, not about joining something, so Explore search
        // stays on the personal and Student pages (it only added long, unrelated cards there).
        if (caller.Page is not ("staff" or "institution" or "admin"))
            tools.Add(Tool("search_opportunities", "Search real published initiatives, initiative sessions and outdoor activities by interest, place, date or format.",
                Props(("query", Str("What the person is looking for")), ("city", Str()), ("mode", Enum("any", "online", "in-person", "hybrid")),
                    ("kind", Enum("any", "initiative", "session", "outdoor"))), "query"));
        if (personalPage)
            tools.Add(Tool("open_page", "Open a DeepSprout page for the person.", Props(("page", Enum(Pages.Keys.ToArray()))), "page"));
        if (caller.Student && (personalPage || caller.Page == "student"))
        {
            tools.Add(Tool("get_my_assignments", "The person's own assigned tasks and deadlines in the initiatives where they are a student."));
            tools.Add(Tool("explain_task", "Explain one of the student's own tasks: instructions, deliverables, how it is graded, deadline and how to submit.",
                Props(("task_title", Str("Words from the task title, if said")))));
        }
        var staffPage = caller.Page == "staff";
        if ((caller.Coach || caller.Supervisor) && staffPage || caller.Representative && caller.Page == "institution")
        {
            tools.Add(Tool("summarize_participation", "Per initiative: number of enrolled students, sessions held and upcoming, attendance and assignment counts. Use for 'how many students', 'how is attendance', 'how is <initiative> going'. Pass the initiative name when one is mentioned so only that initiative is shown. Counts only, no private personal records.",
                Props(("initiative", Str("Initiative name or words from it, if the person named one")))));
            tools.Add(Tool("get_team", "The Coaches and Supervisors working on the initiatives. Use for 'who are our coaches', 'who supervises <initiative>', 'how many supervisors do we have'.",
                Props(("role", Enum("Coach", "Supervisor")), ("initiative", Str("Initiative name, if said")))));
        }
        if (caller.Coach && staffPage)
        {
            tools.Add(Tool("draft_assignment", "Draft one assignment for the Coach (title, instructions, objectives, deliverables, rubric). Nothing is published until the Coach saves it in Create assignment.",
                Props(("instructions", Str())), "instructions"));
            tools.Add(Tool("suggest_task_content", "Practices from DeepSprout's approved practice catalog that a Coach could build a task around.",
                Props(("practice", Enum(Families.Keys.ToArray())), ("level", Int(1, 3)))));
        }
        if (caller.Supervisor && staffPage)
            tools.Add(Tool("find_missing_records", "Past sessions in the Supervisor's initiatives where confirmed registrations still have no attendance record."));
        if ((caller.Coach || caller.Supervisor) && staffPage)
            tools.Add(Tool("draft_report", "Draft a factual group or initiative report from recorded counts, for the staff member to edit and save as a draft report. Call it even when no initiative is named: it then uses the staff member's own current initiative.",
                Props(("initiative", Str("Initiative name, if said")), ("days", Int(7, 90)), ("role", Enum("Coach", "Supervisor")))));
        if (caller.Representative && caller.Page == "institution")
        {
            tools.Add(Tool("draft_initiative", "Turn the Representative's instructions into an editable Initiative draft (title, summary, sessions, tasks). Nothing is saved until they review it in the Initiative Builder.",
                Props(("instructions", Str())), "instructions"));
            tools.Add(Tool("draft_form", "Draft the questions of a participant form or a competition entry form for the Representative to copy.",
                Props(("kind", Enum("form", "competition")), ("instructions", Str())), "instructions"));
        }
        if (caller.Admin && caller.Page == "admin")
        {
            tools.Add(Tool("moderation_summary", "Open Community reports waiting for human review, with reason codes and the oldest reported posts. Azm never decides moderation outcomes."));
            tools.Add(Tool("draft_practice_content", "Prepare a practice content draft (Depth, Listening & Recall, Visual Observation or Reasoning & Digital Judgment) for human review. Nothing is published.",
                Props(("practice", Enum(Families.Keys.ToArray())), ("level", Int(1, 3)), ("theme", Str())), "practice", "theme"));
        }
        return tools.ToArray();
    }

    public async Task<AzmToolResult> Run(string name, JsonElement args, AzmCaller caller, CancellationToken ct)
    {
        // A tool that is not offered to this caller is refused, even if the model asks for it.
        if (!Definitions(caller).Any(tool => ToolName(tool) == name))
            return Refuse($"The tool {name} is not available in this workspace.");
        try
        {
            return name switch
            {
                "get_today" => await Today(caller, ct),
                "get_recovery_plan" => await Plan(caller, ct),
                "get_activities" => await Activities(caller, ct),
                "get_garden" => await Garden(caller, ct),
                "get_insights" => await Insights(caller, Arg(args, "period") ?? "this-week", ArgBool(args, "compare_to_previous"), ct),
                "get_shield_status" => await Shield(caller, ct),
                "get_my_registrations" => await Registrations(caller, ct),
                "weekly_review" => await WeeklyReview(caller, args, ct),
                "reschedule_activity" => await RescheduleActivity(caller, ct),
                "start_practice" => await StartPractice(caller, args, ct),
                "review_practice" => await ReviewPractice(caller, args, ct),
                "check_in_routine" => await CheckInRoutine(caller, args, ct),
                "propose_routine_change" => await ProposeRoutineChange(caller, args, ct),
                "prepare_registration" => await PrepareRegistration(caller, args, ct),
                "change_automation" => await ChangeAutomation(caller, args, ct),
                "propose_protection_session" => ProposeShield(caller, args, "protection"),
                "propose_usage_reminder" => ProposeShield(caller, args, "reminder"),
                "propose_automation" => await ProposeAutomation(caller, args, ct),
                "list_automations" => await ListAutomations(caller, ct),
                "remember_preference" => RememberPreference(args),
                "draft_community_post" => await DraftPost(args, ct),
                "find_discussions" => await FindDiscussions(Arg(args, "topic") ?? "", ct),
                "search_opportunities" => await SearchOpportunities(caller, args, ct),
                "open_page" => OpenPage(Arg(args, "page")),
                "get_my_assignments" => await Assignments(caller, ct),
                "summarize_participation" => await Participation(caller, Arg(args, "initiative"), ct),
                "get_team" => await Team(caller, args, ct),
                "draft_initiative" => await DraftInitiative(caller, Arg(args, "instructions") ?? "", ct),
                "moderation_summary" => await Moderation(ct),
                "explain_task" => await ExplainTask(caller, Arg(args, "task_title"), ct),
                "draft_assignment" => await DraftAssignment(caller, Arg(args, "instructions") ?? "", ct),
                "suggest_task_content" => await SuggestTaskContent(args, ct),
                "find_missing_records" => await MissingRecords(caller, ct),
                "draft_report" => await DraftReport(caller, args, ct),
                "draft_form" => await DraftForm(Arg(args, "kind") == "competition" ? "competition" : "form", Arg(args, "instructions") ?? "", ct),
                "draft_practice_content" => PracticeDraftRequest(args),
                _ => Refuse("Unknown tool.")
            };
        }
        catch (OperationCanceledException) when (!ct.IsCancellationRequested)
        {
            return Refuse("That lookup took too long. Nothing was changed.");
        }
        catch (Exception error) when (error is DbUpdateException or InvalidOperationException or JsonException or KeyNotFoundException)
        {
            logger.LogWarning("Azm tool {Tool} failed: {Error}", name, error.GetType().Name);
            return Refuse("That information could not be loaded right now. Nothing was changed.");
        }
    }

    private static AzmToolResult Refuse(string reason) => new(new { ok = false, reason });

    private static AzmToolResult OpenPage(string? page)
    {
        if (page is null || !Pages.TryGetValue(page, out var target)) return Refuse("That page is not available.");
        return new(new { ok = true, page = target.Label, note = "A button to open the page is shown to the person." },
            new AzmCard("navigation", new { label = target.Label, href = target.Path }));
    }

    // ---- Reusing existing API actions ------------------------------------------------------------
    // Some answers come from the exact API actions the pages already call (Garden, Insights, Explore,
    // registrations). Running the action in-process with the signed-in request keeps one source of truth:
    // Azm can never see more than the page would show the same person.

    private static TController Controller<TController>(HttpContext http) where TController : ControllerBase
    {
        var controller = ActivatorUtilities.CreateInstance<TController>(http.RequestServices);
        controller.ControllerContext = new ControllerContext { HttpContext = http };
        return controller;
    }

    internal static async Task<T?> ReadAction<TController, T>(HttpContext http,
        Func<TController, Task<ActionResult<T>>> action) where TController : ControllerBase where T : class
    {
        var result = await action(Controller<TController>(http));
        if (result.Value is not null) return result.Value;
        return result.Result is ObjectResult { StatusCode: null or 200, Value: T value } ? value : null;
    }

    internal static async Task<JsonElement?> ReadAction<TController>(HttpContext http,
        Func<TController, Task<IActionResult>> action) where TController : ControllerBase
    {
        var result = await action(Controller<TController>(http));
        return result is ObjectResult { StatusCode: null or 200, Value: { } value }
            ? JsonSerializer.SerializeToElement(value, Web) : null;
    }

    // ---- Small helpers --------------------------------------------------------------------------

    private async Task<IndividualProfile?> Profile(long personId, CancellationToken ct) =>
        await db.Set<IndividualProfile>().AsNoTracking().SingleOrDefaultAsync(row => row.PersonId == personId, ct);

    internal static string? Arg(JsonElement args, string name) =>
        args.ValueKind == JsonValueKind.Object && args.TryGetProperty(name, out var value)
            ? value.ValueKind switch
            {
                JsonValueKind.String => value.GetString()?.Trim() is { Length: > 0 } text ? text : null,
                JsonValueKind.Number => value.GetRawText(),
                _ => null
            } : null;

    internal static int? ArgInt(JsonElement args, string name) =>
        int.TryParse(Arg(args, name), out var number) ? number : null;

    private static bool ArgBool(JsonElement args, string name) =>
        args.ValueKind == JsonValueKind.Object && args.TryGetProperty(name, out var value) &&
        (value.ValueKind == JsonValueKind.True || value.ValueKind == JsonValueKind.String && value.GetString() == "true");

    internal static string[] ArgList(JsonElement args, string name)
    {
        if (args.ValueKind != JsonValueKind.Object || !args.TryGetProperty(name, out var value)) return [];
        if (value.ValueKind == JsonValueKind.String)
            return value.GetString()!.Split([',', ' '], StringSplitOptions.RemoveEmptyEntries | StringSplitOptions.TrimEntries);
        return value.ValueKind == JsonValueKind.Array
            ? value.EnumerateArray().Where(item => item.ValueKind == JsonValueKind.String)
                .Select(item => item.GetString()!.Trim()).Where(item => item.Length > 0).Take(12).ToArray()
            : [];
    }

    internal static string? JsonText(JsonElement element, params string[] names)
    {
        foreach (var name in names)
            if (element.ValueKind == JsonValueKind.Object && element.TryGetProperty(name, out var value) &&
                value.ValueKind is JsonValueKind.String or JsonValueKind.Number)
                return value.ValueKind == JsonValueKind.String ? value.GetString() : value.GetRawText();
        return null;
    }

    internal static string? ToolName(object tool) =>
        JsonSerializer.SerializeToElement(tool, Web).GetProperty("function").GetProperty("name").GetString();

    private static object Tool(string name, string description, object? properties = null, params string[] required) => new
    {
        type = "function",
        function = new { name, description, parameters = new { type = "object", properties = properties ?? new { }, required } }
    };

    private static Dictionary<string, object> Props(params (string Name, object Schema)[] items) =>
        items.ToDictionary(item => item.Name, item => item.Schema);

    private static object Str(string? description = null) =>
        description is null ? new { type = "string" } : new { type = "string", description };

    private static object Enum(params string[] values) => new { type = "string", @enum = values };
    private static object IntEnum(params int[] values) => new { type = "integer", @enum = values };
    private static object Int(int min, int max) => new { type = "integer", minimum = min, maximum = max };
    private static object Bool() => new { type = "boolean" };
    private static object Sites() => new { type = "array", items = Enum(ShieldSites.Keys.Where(key => key != "twitter").ToArray()) };
}
