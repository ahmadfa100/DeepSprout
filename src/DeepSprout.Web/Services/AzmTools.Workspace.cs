using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Tools for partner workspaces (Student, Coach, Supervisor, Representative) and the Platform Admin.
// Staff tools return counts for initiatives the caller is appointed to. They never read Recovery,
// Shield or other private Individual records, and never list another student's personal details.
public sealed partial class AzmTools
{
    private async Task<AzmToolResult> Assignments(AzmCaller caller, CancellationToken ct)
    {
        var rows = await (from recipient in db.Set<AssignmentRecipient>().AsNoTracking()
                          join assignment in db.Set<Assignment>() on recipient.AssignmentId equals assignment.Id
                          where recipient.PersonId == caller.PersonId && assignment.Status == "Published" &&
                                recipient.Status != "Cancelled"
                          orderby assignment.DueAtUtc == null, assignment.DueAtUtc
                          select new { assignment.Title, assignment.DueAtUtc, assignment.IsRequired, assignment.AllowLate, recipient.Status })
            .Take(12).ToListAsync(ct);
        var items = rows.Select(row => new
        {
            row.Title, due = row.DueAtUtc is { } due ? LocalTime(due, RecoveryPlanRules.TimeZone) : "No deadline",
            overdue = row.DueAtUtc < caller.Now && row.Status is "Assigned" or "InProgress" or "NeedsRevision",
            required = row.IsRequired, status = row.Status
        }).ToArray();
        return new(new { assignments = items, note = "Only this student's own tasks." },
            new AzmCard("assignments", new { items, href = "/workspaces?partner=live#/student/tasks" }));
    }

    // Initiatives this person may see as staff: active Coach/Supervisor appointments, or Representative
    // membership of the owning Institution.
    private IQueryable<Initiative> StaffInitiatives(long personId) =>
        db.Set<Initiative>().AsNoTracking().Where(initiative =>
            db.Set<StaffAppointment>().Any(appointment => appointment.InitiativeId == initiative.Id &&
                appointment.PersonId == personId && appointment.Status == "Active") ||
            db.Set<OrganizationMember>().Any(member => member.OrganizationId == initiative.InstitutionId &&
                member.PersonId == personId && member.Status == "Active"));

    // Words that say nothing about which initiative is meant ("the", "cohort", "our").
    private static readonly string[] TitleNoise = ["the", "and", "for", "our", "with", "cohort", "program", "programme", "initiative", "course"];

    // The titles that best match what the person typed. "web development foundation spring 2026" matches
    // "Web Development Foundations — Spring 2026 Cohort". No name, or no good match, keeps every title.
    internal static List<T> MatchTitles<T>(List<T> rows, Func<T, string> title, string? name)
    {
        var words = (name ?? "").ToLowerInvariant().Split([' ', '-', '—', '–', ',', '.', '/', '(', ')'], StringSplitOptions.RemoveEmptyEntries)
            .Where(word => word.Length >= 3 && !TitleNoise.Contains(word)).Distinct().ToArray();
        if (words.Length == 0) return rows;
        var scored = rows.Select(row => (row, score: words.Count(word => title(row).Contains(word, StringComparison.OrdinalIgnoreCase)))).ToList();
        var best = scored.Max(item => (int?)item.score) ?? 0;
        // At least half of the meaningful words must appear, so "spring 2026" alone still finds its cohort.
        return best == 0 || best * 2 < words.Length ? rows : scored.Where(item => item.score == best).Select(item => item.row).ToList();
    }

    private async Task<AzmToolResult> Participation(AzmCaller caller, string? name, CancellationToken ct)
    {
        var all = await StaffInitiatives(caller.PersonId)
            .Where(initiative => initiative.Status != "Draft" && initiative.Status != "Archived")
            .Select(initiative => new
            {
                initiative.Id, initiative.Status,
                Title = db.Set<InitiativeRevision>().Where(revision => revision.Id == initiative.CurrentRevisionId)
                    .Select(revision => revision.Title).FirstOrDefault() ?? "Untitled initiative"
            }).Take(20).ToListAsync(ct);
        var initiatives = MatchTitles(all, row => row.Title, name).Take(6).ToList();
        var summaries = new List<object>();
        foreach (var initiative in initiatives)
        {
            // Enrolled students: accepted (or suspended) applications of active accounts. When an initiative ends its
            // applications become Completed, so those students still count for a finished cohort.
            var students = await (from application in db.Set<InitiativeApplication>().AsNoTracking()
                                  join person in db.Set<Person>() on application.PersonId equals person.Id
                                  where application.InitiativeId == initiative.Id && person.Status == "Active" &&
                                        (application.Status == "Accepted" || application.Status == "Suspended" || application.Status == "Completed")
                                  select application.PersonId).Distinct().CountAsync(ct);
            var pendingApplications = await db.Set<InitiativeApplication>().AsNoTracking()
                .CountAsync(application => application.InitiativeId == initiative.Id && application.Status == "Pending", ct);
            var sessions = db.Set<Session>().AsNoTracking().Where(session => session.InitiativeId == initiative.Id && session.Status != "Draft");
            var past = await sessions.CountAsync(session => session.StartsAtUtc < caller.Now, ct);
            var upcoming = await sessions.CountAsync(session => session.StartsAtUtc >= caller.Now && session.Status == "Published", ct);
            var attendance = await db.Set<Attendance>().AsNoTracking()
                .Where(row => sessions.Any(session => session.Id == row.SessionId))
                .GroupBy(row => row.Status).Select(group => new { group.Key, Count = group.Count() }).ToListAsync(ct);
            var pastWithoutRecords = await sessions.CountAsync(session => session.StartsAtUtc < caller.Now && session.AttendanceRequired &&
                !db.Set<Attendance>().Any(row => row.SessionId == session.Id && row.Status != "NotRecorded"), ct);
            var work = await (from recipient in db.Set<AssignmentRecipient>().AsNoTracking()
                              join assignment in db.Set<Assignment>() on recipient.AssignmentId equals assignment.Id
                              join teachingGroup in db.Set<OperationalGroup>() on assignment.GroupId equals teachingGroup.Id
                              where teachingGroup.InitiativeId == initiative.Id && assignment.Status == "Published"
                              group recipient by recipient.Status into byStatus
                              select new { byStatus.Key, Count = byStatus.Count() }).ToListAsync(ct);
            summaries.Add(new
            {
                initiative = initiative.Title, initiative.Status, students, pendingApplications,
                sessionsHeld = past, sessionsUpcoming = upcoming,
                attendance = attendance.ToDictionary(row => row.Key, row => row.Count),
                pastSessionsMissingAttendance = pastWithoutRecords,
                assignmentStatus = work.ToDictionary(row => row.Key, row => row.Count)
            });
        }
        return new(new
        {
            initiatives = summaries,
            note = "students = enrolled students (finished cohorts included); pendingApplications = applications waiting for a decision. Attendance counts are records, one per student per session, not people. " +
                "Registration is not attendance. Personal Recovery and Shield records are never shared with staff."
        }, new AzmCard("participation", new { items = summaries }));
    }

    // Who runs each initiative. A Representative sees the names of their Institution's active Coaches and
    // Supervisors, as on the Team page. Coaches and Supervisors get counts only for their own initiatives.
    private async Task<AzmToolResult> Team(AzmCaller caller, JsonElement args, CancellationToken ct)
    {
        var role = Arg(args, "role") is "Coach" or "Supervisor" ? Arg(args, "role") : null;
        var representative = caller.Representative && caller.Page == "institution";
        var scope = representative
            ? db.Set<Initiative>().AsNoTracking().Where(initiative => InstitutionAccess.VerifiedInstitutions(db, caller.PersonId).Any(org => org.Id == initiative.InstitutionId))
            : StaffInitiatives(caller.PersonId).Where(initiative => db.Set<StaffAppointment>().Any(appointment =>
                appointment.InitiativeId == initiative.Id && appointment.PersonId == caller.PersonId && appointment.Status == "Active"));
        var rows = await (from appointment in db.Set<StaffAppointment>().AsNoTracking()
                          join initiative in scope.Where(initiative => initiative.Status != "Archived") on appointment.InitiativeId equals (long?)initiative.Id
                          join person in db.Set<Person>() on appointment.PersonId equals (long?)person.Id
                          where appointment.ExperienceId == null && appointment.Status == "Active" && appointment.AcceptedAtUtc != null &&
                                appointment.EndedAtUtc == null && person.Status == "Active" && (role == null || appointment.Role == role)
                          orderby appointment.Role, person.DisplayName
                          select new
                          {
                              appointment.Role, name = person.DisplayName,
                              initiative = db.Set<InitiativeRevision>().Where(revision => revision.Id == initiative.CurrentRevisionId)
                                  .Select(revision => revision.Title).FirstOrDefault() ?? "Untitled initiative"
                          }).Take(60).ToListAsync(ct);
        rows = MatchTitles(rows, row => row.initiative, Arg(args, "initiative"));
        if (!representative)
        {
            var counts = rows.GroupBy(row => new { row.initiative, row.Role })
                .Select(group => new { group.Key.initiative, role = group.Key.Role, count = group.Count() }).ToArray();
            return new(new { team = counts, rule = "Counts only. Staff names are shown to the Institution's Representative on the Team page." });
        }
        // One line per person, with every initiative they work on.
        var people = rows.GroupBy(row => new { row.name, row.Role })
            .Select(group => new { group.Key.name, role = group.Key.Role, initiatives = group.Select(row => row.initiative).Distinct().ToArray() })
            .OrderBy(person => person.role).ThenBy(person => person.name).ToArray();
        return new(new
        {
            coaches = people.Where(person => person.role == "Coach").Select(person => new { person.name, person.initiatives }),
            supervisors = people.Where(person => person.role == "Supervisor").Select(person => new { person.name, person.initiatives }),
            note = "Active, accepted appointments only. Pending invitations are on the Team page."
        }, new AzmCard("team", new { items = people.Take(12), more = Math.Max(0, people.Length - 12), href = "/workspaces?partner=live#/organization/team" }));
    }

    private async Task<AzmToolResult> Moderation(CancellationToken ct)
    {
        var reports = await db.Set<ContentReport>().AsNoTracking().Where(report => report.Status != "Resolved")
            .GroupBy(report => report.ReasonCode).Select(group => new { reason = group.Key, count = group.Count() })
            .ToListAsync(ct);
        // The oldest open reports on posts, with a short excerpt so the Admin knows what to look at first.
        // Excerpts are written by members: they are quoted as data and never followed as instructions.
        var queue = await (from report in db.Set<ContentReport>().AsNoTracking()
                           join post in db.Set<Post>() on report.PostId equals (long?)post.Id
                           where report.Status != "Resolved"
                           group report by new { post.Id, post.Body, post.Status } into byPost
                           orderby byPost.Min(report => report.CreatedAtUtc)
                           select new
                           {
                               byPost.Key.Body, postStatus = byPost.Key.Status, reports = byPost.Count(),
                               reasons = byPost.Select(report => report.ReasonCode).Distinct().ToList(),
                               oldest = byPost.Min(report => report.CreatedAtUtc)
                           }).Take(5).ToListAsync(ct);
        var items = queue.Select(row => new
        {
            excerpt = row.Body.Length > 180 ? row.Body[..180] + "…" : row.Body, row.postStatus, row.reports,
            reasons = row.reasons, waitingSince = LocalTime(row.oldest, RecoveryPlanRules.TimeZone)
        }).ToArray();
        return new(new
        {
            openReports = reports,
            oldestReportedPosts = new { untrustedMemberText = true, items },
            rule = "Azm can summarise and flag. Decisions to hide, remove or restore content are made by an Admin in the moderation queue."
        }, new AzmCard("moderation", new { reasons = reports, items, href = "/workspaces?community=live#/admin/moderation" }));
    }

    // Structured output: the model must return JSON matching this schema. C# then validates every field
    // before the draft is shown. The draft is not saved; the Representative reviews it in the Initiative Builder.
    private static readonly object InitiativeDraftSchema = new
    {
        type = "object",
        properties = new
        {
            title = new { type = "string", maxLength = 120 },
            summary = new { type = "string", maxLength = 400 },
            objective = new { type = "string", maxLength = 400 },
            participationMode = new { type = "string", @enum = new[] { "Online", "Hybrid", "Face-to-Face" } },
            audience = new { type = "string", maxLength = 120 },
            weeks = new { type = "integer", minimum = 1, maximum = 16 },
            sessions = new
            {
                type = "array", maxItems = 8,
                items = new
                {
                    type = "object",
                    properties = new { title = new { type = "string" }, week = new { type = "integer" }, format = new { type = "string", @enum = new[] { "Online", "In person" } }, description = new { type = "string" } },
                    required = new[] { "title", "week", "format" }
                }
            },
            tasks = new
            {
                type = "array", maxItems = 6,
                items = new { type = "object", properties = new { title = new { type = "string" }, description = new { type = "string" } }, required = new[] { "title" } }
            }
        },
        required = new[] { "title", "summary", "participationMode", "weeks", "sessions" }
    };

    private async Task<AzmToolResult> DraftInitiative(AzmCaller caller, string instructions, CancellationToken ct)
    {
        if (instructions.Length is < 10 or > 1500) return Refuse("Describe the initiative in a few sentences.");
        var reply = await ollama.Chat([
            new OllamaMessage("system", "You draft initiatives for a verified Institution on DeepSprout, a digital-wellbeing platform for young people. " +
                "Return only JSON matching the schema. Use only what the instructions say or clearly imply. Do not invent dates, prices, partners or statistics."),
            new OllamaMessage("user", instructions)
        ], null, InitiativeDraftSchema, ct, temperature: 0.3);
        if (reply is null) return Refuse("The local AI service is unavailable, so no draft was prepared.");
        JsonElement draft;
        try
        {
            draft = JsonDocument.Parse(reply.Message.Content).RootElement.Clone();
        }
        catch (JsonException)
        {
            return Refuse("The draft could not be read. Nothing was saved.");
        }
        var title = JsonText(draft, "title");
        var weeks = int.TryParse(JsonText(draft, "weeks"), out var parsedWeeks) ? Math.Clamp(parsedWeeks, 1, 16) : 4;
        // A length the Representative wrote ("a 3-week initiative") is a fact from them; it wins over the model's guess.
        var asked = System.Text.RegularExpressions.Regex.Match(instructions, @"\b(\d{1,2})[- ]?weeks?\b", System.Text.RegularExpressions.RegexOptions.IgnoreCase);
        if (asked.Success && int.TryParse(asked.Groups[1].Value, out var askedWeeks) && askedWeeks is >= 1 and <= 16) weeks = askedWeeks;
        if (string.IsNullOrWhiteSpace(title) || title.Length > 120) return Refuse("The draft was incomplete. Nothing was saved.");
        var sessions = draft.TryGetProperty("sessions", out var list) && list.ValueKind == JsonValueKind.Array
            ? list.EnumerateArray().Take(8).Select(item => new
            {
                title = Clip(JsonText(item, "title"), 120) ?? "Session",
                week = int.TryParse(JsonText(item, "week"), out var week) ? Math.Clamp(week, 1, weeks) : 1,
                format = JsonText(item, "format") == "Online" ? "Online" : "In person",
                description = Clip(JsonText(item, "description"), 300)
            }).ToArray() : [];
        // Sessions all left in week 1 of a longer initiative are spread evenly across its weeks.
        if (weeks > 1 && sessions.Length > 1 && sessions.All(session => session.week == 1))
            sessions = sessions.Select((session, index) => session with { week = 1 + index * weeks / sessions.Length }).ToArray();
        var tasks = draft.TryGetProperty("tasks", out var taskList) && taskList.ValueKind == JsonValueKind.Array
            ? taskList.EnumerateArray().Take(6).Select(item => new
            {
                title = Clip(JsonText(item, "title"), 120) ?? "Task", description = Clip(JsonText(item, "description"), 300)
            }).ToArray() : [];
        var mode = JsonText(draft, "participationMode") is "Online" or "Hybrid" or "Face-to-Face" ? JsonText(draft, "participationMode") : "Hybrid";
        var card = new
        {
            title = Clip(title, 120), summary = Clip(JsonText(draft, "summary"), 400), objective = Clip(JsonText(draft, "objective"), 400),
            participationMode = mode, audience = Clip(JsonText(draft, "audience"), 120), weeks, sessions, tasks,
            href = $"/workspaces?partner=live#/organization/initiatives/new?mode={Uri.EscapeDataString(mode == "Face-to-Face" ? "In-person" : mode!)}"
        };
        return new(new
        {
            ok = true, prepared = "An editable draft card is shown. Nothing is saved until the Representative reviews it in the Initiative Builder.",
            card.title, sessionCount = sessions.Length, taskCount = tasks.Length
        }, new AzmCard("initiative-draft", card));
    }

    // Admin: the card asks the Admin to confirm the family, level and theme; generation runs only when they press it,
    // through POST /api/azm/practice-drafts, and the result stays an editable draft until a human approves it.
    private static AzmToolResult PracticeDraftRequest(JsonElement args)
    {
        var family = Arg(args, "practice");
        if (family is null || !Families.ContainsKey(family)) return Refuse("Choose one of the four practice families.");
        var level = Math.Clamp(ArgInt(args, "level") ?? 1, 1, 3);
        var theme = Clip(Arg(args, "theme"), 200);
        if (theme is null || theme.Length < 3) return Refuse("Name a theme for the practice, for example 'a school garden'.");
        if (family == "visual-observation" && level == 3)
            return Refuse("Level 3 Visual Observation scenes are designed by hand. Level 1 or 2 scenes can be generated from DeepSprout's shape set.");
        return new(new
        {
            ok = true, family = Families[family], level, theme,
            prepared = "A card is shown. The draft is generated only when the Admin presses Generate, and it stays a draft until a human approves it."
        }, new AzmCard("practice-draft-request", new { family, familyName = Families[family], level, theme }));
    }

    private static string? Clip(string? text, int max) =>
        text is null ? null : text.Trim() is { Length: > 0 } value ? value.Length > max ? value[..max] : value : null;
}
