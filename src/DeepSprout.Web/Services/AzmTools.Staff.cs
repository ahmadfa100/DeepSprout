using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Controllers;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// More partner-workspace tools: Coach assignment and report drafts, Supervisor missing-record checks and
// report drafts, Student task explanations, Representative form drafts. They read only what the caller's
// appointment already allows (through the same API actions where one exists) and never read private
// Individual Recovery, Shield or Azm records.
public sealed partial class AzmTools
{
    // Initiatives where the caller holds an active appointment with this role.
    private IQueryable<Initiative> AppointedInitiatives(long personId, string role) =>
        db.Set<Initiative>().AsNoTracking().Where(initiative => initiative.Status != "Draft" && initiative.Status != "Archived" &&
            db.Set<StaffAppointment>().Any(appointment => appointment.InitiativeId == initiative.Id &&
                appointment.PersonId == personId && appointment.Status == "Active" && appointment.Role == role));

    private async Task<(Guid Id, string Title)?> PickInitiative(IQueryable<Initiative> scope, string? name, CancellationToken ct)
    {
        // A running initiative first: that is the one a report is usually about.
        var rows = await scope.OrderByDescending(initiative => initiative.Status == "Published").Select(initiative => new
        {
            initiative.PublicId,
            Title = db.Set<InitiativeRevision>().Where(revision => revision.Id == initiative.CurrentRevisionId)
                .Select(revision => revision.Title).FirstOrDefault() ?? "Untitled initiative"
        }).Take(20).ToListAsync(ct);
        var pick = name is null ? rows.FirstOrDefault() : rows.FirstOrDefault(row => row.Title.Contains(name, StringComparison.OrdinalIgnoreCase)) ?? rows.FirstOrDefault();
        return pick is null ? null : (pick.PublicId, pick.Title);
    }

    // ---- Student: explain one task ------------------------------------------------------------------

    private async Task<AzmToolResult> ExplainTask(AzmCaller caller, string? title, CancellationToken ct)
    {
        var row = await (from recipient in db.Set<AssignmentRecipient>().AsNoTracking()
                         join assignment in db.Set<Assignment>() on recipient.AssignmentId equals assignment.Id
                         where recipient.PersonId == caller.PersonId && assignment.Status == "Published" && recipient.Status != "Cancelled" &&
                               (title == null || assignment.Title.Contains(title))
                         orderby assignment.DueAtUtc == null, assignment.DueAtUtc
                         select new { assignment.Title, assignment.Instructions, assignment.DueAtUtc, assignment.AllowLate, assignment.IsRequired,
                             assignment.AssessmentJson, assignment.SubmissionOptionsJson, recipient.Status }).FirstOrDefaultAsync(ct);
        if (row is null) return Refuse(title is null ? "You have no open tasks." : $"No task of yours is called \"{title}\".");
        string[] Strings(JsonElement root, string name) => root.ValueKind == JsonValueKind.Object && root.TryGetProperty(name, out var list) &&
            list.ValueKind == JsonValueKind.Array ? list.EnumerateArray().Select(item => item.ValueKind == JsonValueKind.String ? item.GetString()! :
                JsonText(item, "title") ?? "").Where(text => text.Length > 0).Take(10).ToArray() : [];
        var assessment = row.AssessmentJson is null ? default : JsonDocument.Parse(row.AssessmentJson).RootElement.Clone();
        var submission = row.SubmissionOptionsJson is null ? default : JsonDocument.Parse(row.SubmissionOptionsJson).RootElement.Clone();
        var facts = new
        {
            task = row.Title, instructions = row.Instructions.Length > 1500 ? row.Instructions[..1500] + "…" : row.Instructions,
            due = row.DueAtUtc is { } due ? LocalTime(due, RecoveryPlanRules.TimeZone) : "No deadline",
            overdue = row.DueAtUtc < caller.Now && row.Status is "Assigned" or "InProgress" or "NeedsRevision",
            lateAllowed = row.AllowLate, required = row.IsRequired, status = row.Status,
            objectives = Strings(assessment, "objectives"), deliverables = Strings(assessment, "deliverables"),
            gradedOn = Strings(assessment, "criteria"), submitBy = Strings(submission, "methods"),
            rule = "Explain the task and how it will be assessed. Do not write the student's submission for them."
        };
        return new(facts, new AzmCard("assignments", new
        {
            items = new[] { new { title = row.Title, due = facts.due, overdue = facts.overdue, required = row.IsRequired, status = row.Status } },
            href = "/workspaces?partner=live#/student/tasks"
        }));
    }

    // ---- Coach: practice suggestions from the approved catalog ----------------------------------

    private async Task<AzmToolResult> SuggestTaskContent(JsonElement args, CancellationToken ct)
    {
        var family = Arg(args, "practice");
        var level = ArgInt(args, "level");
        var items = (await catalog.Published(ct))
            .Where(item => (family is null || item.Type == family) && (level is null || item.Level == level))
            .OrderBy(item => item.Type).ThenBy(item => item.Level).Take(8)
            .Select(item => new { family = Families[item.Type], item.Title, level = (int)item.Level, minutes = (int)item.Minutes,
                about = FamilyInstructions[item.Type] }).ToArray();
        return new(new
        {
            approvedPractices = items,
            rule = "Only these published practices from DeepSprout's approved catalog may be suggested. Do not invent practices."
        }, new AzmCard("practice-suggestions", new { items }));
    }

    // ---- Coach: assignment draft (structured output) -------------------------------------------

    private static readonly object AssignmentDraftSchema = new
    {
        type = "object",
        properties = new
        {
            title = new { type = "string", maxLength = 160 },
            instructions = new { type = "string", maxLength = 2000 },
            objectives = new { type = "array", maxItems = 5, items = new { type = "string" } },
            deliverables = new { type = "array", maxItems = 5, items = new { type = "string" } },
            maxGrade = new { type = "integer", minimum = 10, maximum = 100 },
            criteria = new
            {
                type = "array", maxItems = 5,
                items = new { type = "object", properties = new { title = new { type = "string" }, points = new { type = "integer" }, description = new { type = "string" } }, required = new[] { "title", "points" } }
            }
        },
        required = new[] { "title", "instructions", "objectives", "deliverables", "maxGrade", "criteria" }
    };

    private async Task<AzmToolResult> DraftAssignment(AzmCaller caller, string instructions, CancellationToken ct)
    {
        if (instructions.Length is < 10 or > 1500) return Refuse("Describe the task in a few sentences.");
        var practices = (await catalog.Published(ct)).Select(item => $"{Families[item.Type]} level {item.Level}: {item.Title}").Take(16);
        var reply = await ollama.Chat([
            new OllamaMessage("system", "You draft one assignment for a Coach on DeepSprout, a digital-wellbeing platform for young people. " +
                "Return only JSON matching the schema. Rubric points must add up to maxGrade. Use only what the Coach asked for. " +
                "If you mention a practice, use only one of these approved DeepSprout practices: " + string.Join("; ", practices) + ". Do not invent dates, links or files."),
            new OllamaMessage("user", instructions)
        ], null, AssignmentDraftSchema, ct, temperature: 0.3);
        if (reply is null) return Refuse("The local AI service is unavailable, so no draft was prepared.");
        JsonElement draft;
        try { draft = JsonDocument.Parse(reply.Message.Content).RootElement.Clone(); }
        catch (JsonException) { return Refuse("The draft could not be read. Nothing was saved."); }
        var title = Clip(JsonText(draft, "title"), 160);
        var body = Clip(JsonText(draft, "instructions"), 2000);
        if (title is null || body is null) return Refuse("The draft was incomplete. Nothing was saved.");
        string[] List(string name) => draft.TryGetProperty(name, out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Select(item => Clip(item.ValueKind == JsonValueKind.String ? item.GetString() : null, 200)).OfType<string>().Take(5).ToArray() : [];
        var criteria = draft.TryGetProperty("criteria", out var rows) && rows.ValueKind == JsonValueKind.Array
            ? rows.EnumerateArray().Take(5).Select(item => new
            {
                title = Clip(JsonText(item, "title"), 80) ?? "Criterion",
                points = int.TryParse(JsonText(item, "points"), out var points) ? Math.Clamp(points, 1, 100) : 10,
                description = Clip(JsonText(item, "description"), 200)
            }).ToArray() : [];
        // The Coach's form requires rubric points to add up to the maximum grade, so the total is taken from the rubric.
        var maxGrade = criteria.Length > 0 ? criteria.Sum(item => item.points) : (int?)null;
        var card = new
        {
            title, instructions = body, objectives = List("objectives"), deliverables = List("deliverables"), maxGrade, criteria,
            href = "/workspaces?partner=live#/mentor/assignments"
        };
        return new(new
        {
            ok = true, prepared = "An editable assignment draft is shown. Nothing is published until the Coach opens it in Create assignment, chooses the group, deadline and students, and saves it.",
            title, criteria = criteria.Length, maxGrade
        }, new AzmCard("assignment-draft", card));
    }

    // ---- Supervisor: sessions with missing attendance records -----------------------------------

    private async Task<AzmToolResult> MissingRecords(AzmCaller caller, CancellationToken ct)
    {
        var scope = AppointedInitiatives(caller.PersonId, "Supervisor").Select(initiative => initiative.Id);
        var rows = await (from session in db.Set<Session>().AsNoTracking()
                          where session.InitiativeId != null && scope.Contains(session.InitiativeId.Value) &&
                                session.Status != "Draft" && session.Status != "Cancelled" && session.AttendanceRequired &&
                                session.StartsAtUtc < caller.Now
                          let registered = db.Set<SessionRegistration>().Count(row => row.SessionId == session.Id && row.Status == "Confirmed")
                          let recorded = db.Set<Attendance>().Count(row => row.SessionId == session.Id && row.Status != "NotRecorded")
                          where registered > recorded
                          orderby session.StartsAtUtc descending
                          select new { session.Title, session.StartsAtUtc, session.TimeZoneId, registered, recorded }).Take(10).ToListAsync(ct);
        var items = rows.Select(row => new
        {
            session = row.Title, when = LocalTime(row.StartsAtUtc, row.TimeZoneId), registered = row.registered,
            recorded = row.recorded, missing = row.registered - row.recorded
        }).ToArray();
        return new(new
        {
            sessionsMissingRecords = items,
            note = items.Length == 0 ? "Every past session that requires attendance has a record for each confirmed registration." :
                "Counts only. Registration is not attendance; records are entered by the Supervisor in the Attendance Center."
        }, new AzmCard("missing-records", new { items, href = "/workspaces?partner=live#/supervisor/attendance" }));
    }

    // ---- Coach and Supervisor: factual report draft -> saved only as a Draft report on confirmation --------

    private static readonly object ReportDraftSchema = new
    {
        type = "object",
        properties = new
        {
            observations = new { type = "string", maxLength = 1500 },
            issues = new { type = "string", maxLength = 1000 },
            recommendations = new { type = "string", maxLength = 1000 }
        },
        required = new[] { "observations", "issues", "recommendations" }
    };

    private async Task<AzmToolResult> DraftReport(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var role = caller.Supervisor && !(caller.Coach && Arg(args, "role") == "Coach") ? "Supervisor" : caller.Coach ? "Coach" : null;
        if (role is null) return Refuse("Reports are written by Coaches and Supervisors.");
        if (await PickInitiative(AppointedInitiatives(caller.PersonId, role), Arg(args, "initiative"), ct) is not { } initiative)
            return Refuse($"You have no active {role} appointment.");
        var days = Math.Clamp(ArgInt(args, "days") ?? 30, 7, 90);
        var to = caller.Today;
        var from = to.AddDays(1 - days);
        // The same action the Reports page calls, so the numbers are exactly what the person is allowed to see.
        var data = await ReadAction<InitiativeReportsController>(caller.Http, controller => controller.Index(role, initiative.Id, from, to, null, ct));
        if (data is not { } report) return Refuse("The report data could not be loaded for this initiative.");
        var numbers = new
        {
            period = $"{Readable(from)} to {Readable(to)}",
            assignments = report.TryGetProperty("metrics", out var metrics) ? metrics : default,
            participation = report.TryGetProperty("participation", out var participation) && participation.ValueKind == JsonValueKind.Object ? participation : (JsonElement?)null
        };
        var reply = await ollama.Chat([
            new OllamaMessage("system", "You draft a factual staff report for a DeepSprout initiative from counts only. " +
                "Return JSON matching the schema. Use only the numbers given; do not invent names, causes, quotes or numbers. " +
                "Write short plain sentences with the actual numbers, for example 'Three tasks are overdue.' Never write 'exceeds zero'. " +
                "If a number is zero or missing, say so plainly. Issues are only problems shown by the numbers; recommendations are concrete next steps."),
            new OllamaMessage("user", JsonSerializer.Serialize(numbers, Web))
        ], null, ReportDraftSchema, ct, temperature: 0.2);
        if (reply is null) return Refuse("The local AI service is unavailable, so no draft was prepared.");
        JsonElement draft;
        try { draft = JsonDocument.Parse(reply.Message.Content).RootElement.Clone(); }
        catch (JsonException) { return Refuse("The draft could not be read. Nothing was saved."); }
        var groups = report.TryGetProperty("groups", out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Select(item => new { id = JsonText(item, "id"), name = JsonText(item, "name") }).ToArray() : [];
        return new(new
        {
            ok = true, role, initiative = initiative.Title, numbers,
            prepared = "An editable report draft is shown. It is saved only as a Draft report if the person confirms, and it is submitted only from the Reports page."
        }, new AzmCard("report-draft", new
        {
            role, initiativeId = initiative.Id, initiative = initiative.Title, from, to, groups,
            observations = Clip(JsonText(draft, "observations"), 1500) ?? "", issues = Clip(JsonText(draft, "issues"), 1000) ?? "",
            recommendations = Clip(JsonText(draft, "recommendations"), 1000) ?? "",
            href = $"/workspaces?partner=live#/{(role == "Coach" ? "mentor" : "supervisor")}/reports"
        }));
    }

    // ---- Representative: form or competition question draft (text only) ------------------------------

    private static readonly object FormDraftSchema = new
    {
        type = "object",
        properties = new
        {
            title = new { type = "string", maxLength = 120 },
            description = new { type = "string", maxLength = 400 },
            questions = new
            {
                type = "array", maxItems = 10,
                items = new
                {
                    type = "object",
                    properties = new
                    {
                        label = new { type = "string" }, type = new { type = "string", @enum = new[] { "Short text", "Long text", "Single choice", "Multiple choice", "Rating", "Number", "Date" } },
                        options = new { type = "array", items = new { type = "string" } }, required = new { type = "boolean" }
                    },
                    required = new[] { "label", "type" }
                }
            }
        },
        required = new[] { "title", "questions" }
    };

    private async Task<AzmToolResult> DraftForm(string kind, string instructions, CancellationToken ct)
    {
        if (instructions.Length is < 10 or > 1500) return Refuse("Describe the form or competition in a few sentences.");
        var reply = await ollama.Chat([
            new OllamaMessage("system", $"You draft a {(kind == "competition" ? "competition entry form with its questions" : "participant form")} for an Institution on DeepSprout. " +
                "Return only JSON matching the schema. Ask only for information the instructions need; never ask for health, recovery or browsing details."),
            new OllamaMessage("user", instructions)
        ], null, FormDraftSchema, ct, temperature: 0.3);
        if (reply is null) return Refuse("The local AI service is unavailable, so no draft was prepared.");
        JsonElement draft;
        try { draft = JsonDocument.Parse(reply.Message.Content).RootElement.Clone(); }
        catch (JsonException) { return Refuse("The draft could not be read."); }
        var questions = draft.TryGetProperty("questions", out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Take(10).Select(item => new
            {
                label = Clip(JsonText(item, "label"), 200) ?? "Question", type = Clip(JsonText(item, "type"), 20) ?? "Short text",
                options = item.TryGetProperty("options", out var options) && options.ValueKind == JsonValueKind.Array
                    ? options.EnumerateArray().Select(option => Clip(option.ValueKind == JsonValueKind.String ? option.GetString() : null, 80)).OfType<string>().Take(8).ToArray() : [],
                required = item.TryGetProperty("required", out var required) && required.ValueKind == JsonValueKind.True
            }).ToArray() : [];
        return new(new
        {
            ok = true, questions = questions.Length,
            prepared = "A text draft is shown. The Form and Competition builders in this build are browser-local demonstrations, so Azm does not save into them; the Representative copies what they want."
        }, new AzmCard("text-draft", new { kind, title = Clip(JsonText(draft, "title"), 120), description = Clip(JsonText(draft, "description"), 400), questions }));
    }
}
