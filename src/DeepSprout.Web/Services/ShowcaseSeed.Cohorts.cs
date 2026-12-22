using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Models;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    private const string NebrasLab = "Nebras AI Lab, King Hussein Business Park, Amman";
    private const string FieldCentre = "Green Horizons Field Centre, Ajloun";
    private readonly Guid campId = Guid.NewGuid();
    private readonly Dictionary<string, (PracticeExercise Exercise, PracticeVersion Version)> practices = new();

    // Materializes the published catalog the way the practice player does, dated before any seeded history.
    private async Task SeedPracticeCatalog()
    {
        await catalog.LockCatalog(ct);
        foreach (var exercise in await catalog.Published(ct))
        {
            var version = await catalog.Pin(exercise, At(Day(2025, 12, 1), 8), ct)
                ?? throw new InvalidOperationException("Could not pin practice " + exercise.Code);
            practices[exercise.Code] = (PracticeExercise.Read(version.ContentJson)!, version);
        }
        drillVersion = practices["practice-digital-judgment-l1-b"].Version;
    }

    private static IEnumerable<DateOnly> Weekly(DateOnly first, DateOnly last, int stepDays = 7)
    {
        for (var day = first; day <= last; day = day.AddDays(stepDays)) yield return day;
    }

    // ───────────────────────────── Completed 2026 cohorts ─────────────────────────────

    private async Task SeedHistory()
    {
        cohortH1 = await MakeInitiative(nebras, "rania", new(
            "Web Development Foundations — Spring 2026 Cohort", "Software Engineering",
            "Give career changers and graduates a solid foundation in HTML, CSS and JavaScript so they can build and publish accessible websites.",
            "A 13-week online foundations course in semantic HTML, responsive CSS and modern JavaScript, with three graded projects.",
            "Weekly live sessions on Sunday evenings, mentor feedback on every project and a final portfolio review.",
            Day(2026, 2, 15), Day(2026, 5, 14), Day(2026, 1, 20), Day(2026, 2, 14), Day(2026, 1, 18), "Online", "Young adults (18–30)", 20, "",
            "Basic computer skills. No prior programming experience required.",
            "Attend at least 80% of sessions and have all three projects approved.", "assets/home-redesign/sunset-overlook.jpg",
            [("Module 1 — Semantic HTML", "Document structure, accessibility basics, publishing with GitHub Pages.", Day(2026, 2, 15)),
             ("Module 2 — Responsive CSS", "Flexbox, Grid and mobile-first media queries.", Day(2026, 3, 8)),
             ("Module 3 — JavaScript", "DOM, events, state and browser storage.", Day(2026, 4, 5))]), OrderH1, completed: true);
        await Staff(cohortH1, "omar", "khaled", Day(2026, 2, 1), "Spring 2026 Cohort", "Foundations of web development");
        foreach (var key in OrderH1)
        {
            var joined = Day(Join(key).Year, Join(key).Month, Join(key).Day);
            var applied = joined < Day(2026, 1, 22) ? Day(2026, 1, 22) : joined;
            var accepted = applied.AddDays(1) > Day(2026, 2, 14) ? Day(2026, 2, 14) : applied.AddDays(1);
            await Admit(cohortH1, key, applied, accepted, "Online", completed: true);
        }
        string[] h1 = ["Kickoff: how the web works", "Semantic HTML and document outline", "Accessibility fundamentals", "Publishing with Git and GitHub Pages",
            "CSS box model and typography", "Flexbox layouts", "CSS Grid layouts", "Responsive design and media queries", "JavaScript fundamentals",
            "DOM and events", "State, storage and modules", "Testing JavaScript with Jest", "Portfolio review and next steps"];
        await Sessions(cohortH1, Weekly(Day(2026, 2, 15), Day(2026, 5, 10)).Select((day, i) => new SessionSpec(day, 18, 20, h1[i], "Online")));
        await Attendance(cohortH1, (_, _) => true);
        await Assignments(cohortH1, "omar", TasksH1, OrderH1);
        await Completions(cohortH1, "NA-WDF-2026", key => "Completed");
        await Report(cohortH1, TasksH1, OrderH1, Day(2026, 2, 15), Day(2026, 5, 14),
            "All eight students completed the course; project quality improved steadily from Module 1 to Module 3.",
            "Two students needed revisions on the lightbox focus handling.", "Offer an accessibility clinic early in the next cohort.");

        cohortH2 = await MakeInitiative(nebras, "rania", new(
            "Data Analytics with Python — Summer 2026 Cohort", "Data Science",
            "Equip learners to clean, analyse and communicate real-world data with Python, pandas and visualisation libraries.",
            "A 12-week online program covering pandas, exploratory analysis, dashboards and a final analytics case study.",
            "Tuesday evening live sessions with Jordanian open datasets (air quality, retail, transport).",
            Day(2026, 6, 16), Day(2026, 9, 8), Day(2026, 5, 20), Day(2026, 6, 14), Day(2026, 5, 18), "Online", "Young adults (18–30)", 20, "",
            "Comfortable with spreadsheets; basic Python is helpful but not required.",
            "Attend at least 80% of sessions and pass the final case study.", "assets/home-redesign/pottery-workshop.jpg",
            [("Module 1 — Data wrangling", "pandas, cleaning and joins.", Day(2026, 6, 16)),
             ("Module 2 — Visual analysis", "Matplotlib, dashboards and storytelling.", Day(2026, 7, 14)),
             ("Module 3 — Case study", "End-to-end analysis and recommendations.", Day(2026, 8, 11))]), OrderH2, completed: true);
        await Staff(cohortH2, "lina", "khaled", Day(2026, 6, 1), "Summer 2026 Cohort", "Applied data analytics");
        foreach (var key in OrderH2)
        {
            var joined = Day(Join(key).Year, Join(key).Month, Join(key).Day);
            var applied = joined < Day(2026, 5, 25) ? Day(2026, 5, 25) : joined;
            var accepted = applied.AddDays(2) > Day(2026, 6, 14) ? Day(2026, 6, 14) : applied.AddDays(2);
            await Admit(cohortH2, key, applied, accepted, "Online", completed: true);
        }
        string[] h2 = ["Python and notebooks refresher", "pandas: selecting and filtering", "Cleaning messy data", "Joins and reshaping",
            "Exploratory analysis", "Visualisation principles", "Matplotlib and seaborn", "Building a dashboard", "Statistics for analysts",
            "Case study scoping", "Case study clinic", "Presenting insights", "Final presentations"];
        await Sessions(cohortH2, Weekly(Day(2026, 6, 16), Day(2026, 9, 8)).Select((day, i) => new SessionSpec(day, 19, 21, h2[i], "Online")));
        await Attendance(cohortH2, (_, _) => true);
        await Assignments(cohortH2, "lina", TasksH2, OrderH2);
        await Completions(cohortH2, "NA-DAP-2026", key => key == "kareem" ? "NotMet" : "Completed");
        await Report(cohortH2, TasksH2, OrderH2, Day(2026, 6, 16), Day(2026, 9, 8),
            "Five of six students completed; the case studies were of a consistently professional standard.",
            "One final case study was rejected for academic integrity reasons.", "Introduce an integrity briefing in week one.");
    }

    private static DateOnly Join(string key) => Accounts.Single(row => row.Key == key).Joined;

    private async Task Completions(Cohort cohort, string prefix, Func<string, string> status)
    {
        var evaluated = cohort.Terms.EndsAtUtc.AddDays(2);
        var number = 1;
        var taskIds = cohort.Tasks.Select(task => task.Id).ToArray();
        foreach (var key in cohort.Roster)
        {
            var person = P(key);
            var sessions = cohort.Sessions.Select(row => row.Id).ToArray();
            var present = await db.Attendance.CountAsync(row => row.PersonId == person.Id && sessions.Contains(row.SessionId) &&
                (row.Status == "Present" || row.Status == "Late"), ct);
            var grades = await (from review in db.ReviewDecision
                                join attempt in db.SubmissionAttempt on review.AttemptId equals attempt.Id
                                join recipient in db.AssignmentRecipient on attempt.RecipientId equals recipient.Id
                                where recipient.PersonId == person.Id && taskIds.Contains(recipient.AssignmentId) &&
                                    review.Score != null && review.Decision != "NeedsRevision"
                                select review.Score!.Value).ToListAsync(ct);
            var result = status(key);
            var completion = await Save(new Completion
            {
                PublicId = Guid.NewGuid(), Kind = "Initiative", PersonId = person.Id, ApplicationId = cohort.Applications[key].Id,
                Status = result, EvaluatorPersonId = cohort.Rep.Id, EvaluatedAtUtc = evaluated, CreatedAtUtc = evaluated,
                BasisJson = JsonSerializer.Serialize(new
                {
                    attendanceRate = Math.Round(present / (double)sessions.Length, 2), sessionsAttended = present, sessions = sessions.Length,
                    averageGrade = grades.Count == 0 ? (decimal?)null : Math.Round(grades.Average(), 1),
                    certificateNo = result == "Completed" ? $"{prefix}-{number++:D4}" : null,
                    note = result == "Completed" ? "Completion certificate issued." : "Completion criteria not met: final project not accepted."
                }, Json)
            });
            Audit("session.Completion", completion.Id, cohort.Rep.Id, "Representative", "InitiativeCompletionDecided", null, result, evaluated);
            Notify(person.Id, ApplicationKind, cohort.Applications[key].Id, "initiative.application.decision", evaluated, read: true, status: "Completed");
        }
        await db.SaveChangesAsync(ct);
    }

    // ───────────────────────────── Current programs ─────────────────────────────

    private async Task SeedCurrentPrograms()
    {
        await SeedInitiativeA();
        await SeedInitiativeB();
        await SeedInitiativeE();
        await SeedSpringInitiative();
    }

    private async Task SeedInitiativeA()
    {
        cohortA = await MakeInitiative(nebras, "rania", new(
            "Full-Stack Software Development Bootcamp — Winter 2026", "Software Engineering",
            "Prepare job-ready full-stack developers who can design databases, build secure APIs with ASP.NET Core and deliver accessible React front ends.",
            "A 15-week online bootcamp: responsive front ends, relational databases, secure REST APIs, React dashboards and a capstone project with a recorded demonstration.",
            "Two live online sessions per week (Sunday and Wednesday, 18:00–20:00 Amman time), weekly mentoring, six graded projects and a capstone demo day. Graduates receive a Nebras Academy certificate and an introduction to partner employers.",
            Day(2026, 10, 18), Day(2027, 1, 28), Day(2026, 9, 1), Day(2026, 10, 10), Day(2026, 8, 30), "Online", "Graduates and career changers (18–35)", 12, "",
            "Completed Web Development Foundations or equivalent HTML/CSS/JavaScript experience. A laptop that can run Visual Studio Code and Docker.",
            "Attend at least 80% of live sessions, have at least five of the six projects approved, and present the capstone demo.",
            "assets/home-redesign/sunset-overlook.jpg",
            [("Module 1 — Responsive front end", "Semantic HTML, CSS Grid, accessibility. Project: portfolio landing page.", Day(2026, 10, 18)),
             ("Module 2 — Relational databases", "Modelling, normalization, SQL Server. Project: bookstore database.", Day(2026, 11, 1)),
             ("Module 3 — Secure REST APIs", "ASP.NET Core, EF Core, JWT, OWASP API Top 10. Project: secure API.", Day(2026, 11, 15)),
             ("Module 4 — React dashboards", "Components, data fetching, charts. Project: operations dashboard.", Day(2026, 12, 6)),
             ("Module 5 — Engineering practice", "Technical writing, ADRs, CI/CD, deployment.", Day(2026, 12, 20)),
             ("Milestone — Capstone demo day", "Recorded demonstration and live Q&A with employer guests.", Day(2027, 1, 24))]), TeamA, completed: false);
        await Staff(cohortA, "omar", "khaled", Day(2026, 10, 5), "Winter 2026 Cohort — Full-Stack", "Full-stack software development cohort");
        var accept = new[] { 11, 11, 12, 12, 11, 12, 13, 12, 13, 13 };
        for (var i = 0; i < TeamA.Length; i++)
        {
            var joined = Day(Join(TeamA[i]).Year, Join(TeamA[i]).Month, Join(TeamA[i]).Day);
            var applied = joined < Day(2026, 9, 3) ? Day(2026, 9, 3 + i * 3) : joined.AddDays(1);
            await Admit(cohortA, TeamA[i], applied, Day(2026, 10, accept[i]), "Online", acceptedBy: i % 3 == 2 ? "khaled" : null);
        }
        await Rejected(cohortA, "ghaida", Day(2026, 10, 2), Day(2026, 10, 9),
            "The bootcamp requires completion of Web Development Foundations or equivalent experience. Please apply to the Spring 2027 UI/UX program or the next Foundations cohort.");

        string[] titles = ["Kickoff and developer environment setup", "HTML semantics and accessibility", "CSS layout: Flexbox and Grid",
            "Responsive design and media queries", "JavaScript fundamentals", "DOM, events and fetch", "Relational modelling and normalization",
            "SQL joins, indexes and transactions", "ASP.NET Core Web API fundamentals", "EF Core and data access", "Authentication with JWT",
            "API security: OWASP API Top 10", "Code review clinic", "Testing APIs with xUnit", "React components and state",
            "React data fetching and routing", "Dashboard UI patterns and charts", "Accessibility and performance audit",
            "Writing technical reports and ADRs", "Deployment to Azure App Service", "Capstone planning workshop", "Capstone stand-up and mentoring",
            "CI/CD with GitHub Actions", "Observability and logging", "Capstone mentoring I", "Capstone mentoring II", "Mock technical interviews",
            "Demo recording workshop", "Capstone demo day", "Graduation and career next steps"];
        var days = Weekly(Day(2026, 10, 18), Day(2027, 1, 24)).SelectMany(sunday => new[] { sunday, sunday.AddDays(3) }).ToArray();
        await Sessions(cohortA, days.Select((day, i) => new SessionSpec(day, 18, 20, titles[i], "Online",
            Description: $"Live online session for Module {Math.Min(6, i / 6 + 1)}. Bring questions on the current project.")));
        var forced = new Dictionary<string, int[]> { ["rawan"] = [5], ["ali"] = [9, 14], ["yazan"] = [16], ["noor"] = [17], ["tariq"] = [8, 10, 12] };
        await Attendance(cohortA, (_, _) => true, (key, session) =>
            forced.TryGetValue(key, out var list) && list.Contains(cohortA.Sessions.IndexOf(session)) ? "Absent" : null);
        await Excuses(cohortA,
        [
            ("rawan", "Accepted", "I had a high fever and the clinic advised 24 hours of rest. The medical note is attached.", "medical-note-photo.png",
                "Medical note provided and the student informed me before the session. Recommend accepting.", "Accepted with the medical note. Please watch the session recording."),
            ("ali", "Accepted", "My final exam at the University of Jordan was scheduled at the same time as the session. The official exam schedule is attached.",
                "exam-schedule-confirmation.pdf", "Exam clash confirmed by the official schedule. Recommend accepting.", "Accepted: documented exam clash."),
            ("tariq", "Rejected", "I forgot the session was on that day.", null,
                "No valid reason given, and this is a repeated absence. Recommend rejecting.", "Rejected. Forgetting a scheduled session is not an excusable reason under the attendance policy; please book a mentoring call to plan your catch-up."),
            ("yazan", "Recommended", "A scheduled JEPCO power outage in our area cut my internet during the whole session.", null,
                "The outage is listed on the JEPCO maintenance schedule for that evening. Recommend accepting.", null),
            ("noor", "Submitted", "I was in a minor car accident on the way home and could not join online. I can share the police report if needed.", null, null, null),
            ("tariq", "Submitted", "Family obligations this week.", null, null, null),
        ]);
        await Assignments(cohortA, "omar", TasksA, TeamA);
        await Report(cohortA, TasksA, TeamA, Day(2026, 11, 1), Day(2026, 11, 30),
            "Modules 1–3 are complete. Database and API projects show strong progress; Sara Al-Hassan and Hamza Al-Khatib are producing industry-quality work.",
            "Tariq Obeidat has missed several sessions and has not submitted the API project. Ali Al-Najjar still owes the API revision.",
            "Schedule a catch-up plan with Tariq; offer an extra API security clinic before the dashboard project.");
    }

    private async Task SeedInitiativeB()
    {
        cohortB = await MakeInitiative(nebras, "rania", new(
            "Applied Artificial Intelligence Professional Program 2026–27", "Artificial Intelligence",
            "Train practitioners to frame, build, evaluate and responsibly deploy machine-learning and LLM-based systems on real Jordanian datasets.",
            "An 18-week hybrid program: weekly online sessions plus fortnightly in-person labs, five milestones and a final project presented at Demo Day.",
            "Tuesday evening online sessions (19:00–21:00) and Saturday morning labs (10:00–13:00) at the Nebras AI Lab. Milestones cover problem framing, baseline models, retrieval-augmented generation, responsible AI and final delivery.",
            Day(2026, 10, 4), Day(2027, 2, 11), Day(2026, 8, 20), Day(2026, 9, 30), Day(2026, 8, 18), "Hybrid", "Graduates and professionals (20–35)", 10, NebrasLab,
            "Python programming and basic statistics. Completion of Data Analytics with Python or equivalent experience is recommended.",
            "Attend at least 80% of online sessions and labs, pass all five milestones and present the final project at Demo Day.",
            "assets/home-redesign/pottery-workshop.jpg",
            [("Milestone 1 — Problem framing and data audit", "Report due 25 October.", Day(2026, 10, 25)),
             ("Milestone 2 — Baseline models", "Evaluation notebook due 15 November; review panel 21 November.", Day(2026, 11, 15)),
             ("Milestone 3 — Retrieval-augmented generation", "RAG system and demo due 13 December; peer demos 19 December.", Day(2026, 12, 13)),
             ("Milestone 4 — Responsible AI assessment", "Assessment and risk register due 24 December.", Day(2026, 12, 24)),
             ("Milestone 5 — Final delivery and Demo Day", "Final report and recorded demo due 4 February; Demo Day 6 February.", Day(2027, 2, 6))]),
            OrderB, completed: false);
        await Staff(cohortB, "lina", "khaled", Day(2026, 9, 28), "AI Cohort 2026–27", "Applied AI professional cohort");
        string?[] modes = [null, "InPerson", null, null, null, "InPerson", null, null, null];
        for (var i = 0; i < 9; i++)
        {
            var key = OrderB[i];
            var joined = Day(Join(key).Year, Join(key).Month, Join(key).Day);
            var applied = joined < Day(2026, 8, 24) ? Day(2026, 8, 24 + i) : joined.AddDays(1);
            await Admit(cohortB, key, applied, Day(2026, 9, 30).AddDays(i % 3), modes[i], acceptedBy: i % 4 == 3 ? "khaled" : null);
        }
        var yousef = await Admit(cohortB, "yousef", Day(2026, 9, 22), Day(2026, 10, 1), null);
        var left = At(Day(2026, 12, 10), 9, 40);
        yousef.Status = "Withdrawn";
        yousef.EndedAtUtc = left;
        yousef.EndReason = "Withdrawn";
        var placement = cohortB.Placements["yousef"];
        placement.Status = "Ended";
        placement.EndedAtUtc = left;
        placement.EndReason = "Withdrawn";
        Audit(ApplicationKind, yousef.Id, P("yousef").Id, "Student", "Withdrawn", "Accepted", "Withdrawn", left,
            reason: "Accepted a full-time position that conflicts with the Saturday labs.");
        Notify(P("yousef").Id, ApplicationKind, yousef.Id, "initiative.application.decision", left, read: true, status: "Withdrawn");
        // The released seat went to the first person on the waiting list.
        var reem = await Waitlisted(cohortB, "reem", Day(2026, 9, 27), offeredAt: left.AddMinutes(5), acceptedAt: At(Day(2026, 12, 11), 18, 20));
        cohortB.Applications["reem"] = reem;
        cohortB.Placements["reem"] = await Save(new GroupMembership
        {
            GroupId = cohortB.Group.Id, ApplicationId = reem.Id, PersonId = P("reem").Id, Status = "Active",
            StartedAtUtc = At(Day(2026, 12, 12), 10), InvitedByPersonId = cohortB.Rep.Id, CreatedAtUtc = At(Day(2026, 12, 12), 10)
        });
        await Waitlisted(cohortB, "mais", Day(2026, 9, 29), null, null);

        var online = new[] { "Program kickoff and the AI landscape", "Python for data work refresher", "Problem framing and success metrics",
            "Data quality and labelling", "Classical ML baselines", "Model evaluation and metrics", "Feature engineering for text",
            "Embeddings and semantic search", "Retrieval-augmented generation", "Prompt design and guardrails", "Evaluating LLM applications",
            "Responsible AI and bias assessment", "MLOps: packaging and serving models", "Monitoring models in production", "Project clinic I",
            "Project clinic II", "Technical writing for ML projects", "Final rehearsal", "Q&A and wrap-up" };
        var labs = new[] { "Lab: data audit workshop", "Lab: baseline model hackathon", "Lab: embedding experiments", "Milestone 2 review panel",
            "Lab: building a RAG pipeline", "Milestone 3 demos and peer review", "Responsible AI red-teaming workshop", "Project integration sprint",
            "Final rehearsal with mentors", "Demo Day" };
        var specs = Weekly(Day(2026, 10, 6), Day(2027, 2, 9)).Select((day, i) => new SessionSpec(day, 19, 21, online[i], "Online"))
            .Concat(Weekly(Day(2026, 10, 10), Day(2027, 2, 6), 14).Take(9).Append(Day(2027, 2, 6)).Distinct()
                .Select((day, i) => new SessionSpec(day, 10, 13, labs[i], "InPerson", NebrasLab, "Bring your laptop; the lab provides GPU access.")));
        await Sessions(cohortB, specs);
        var leftAt = left;
        var joinedAt = At(Day(2026, 12, 12), 10);
        var forced = new Dictionary<string, int[]> { ["kareem"] = [6, 11, 13], ["hala"] = [9], ["faris"] = [12], ["zaid"] = [14], ["leen"] = [15] };
        await Attendance(cohortB, (key, session) => key switch
        {
            "yousef" => session.StartsAtUtc < leftAt,
            "reem" => session.StartsAtUtc > joinedAt,
            _ => true
        }, (key, session) => forced.TryGetValue(key, out var list) && list.Contains(cohortB.Sessions.IndexOf(session)) ? "Absent" : null);
        await Excuses(cohortB,
        [
            ("hala", "Accepted", "I accompanied my mother to a hospital appointment at King Hussein Cancer Center; no one else could take her.", "hospital-appointment-letter.pdf",
                "Documented family medical appointment. Recommend accepting.", "Accepted. Please complete the lab exercise from the shared notebook."),
            ("kareem", "Accepted", "I travelled to Riyadh for a final-round job interview. My itinerary is attached.", "travel-itinerary.pdf",
                "Career-related travel with documentation. Recommend accepting.", "Accepted. Good luck with the outcome; catch up through the lab notes."),
            ("faris", "Rejected", "I overslept after a late night.", null, "Not an excusable reason under the attendance policy.",
                "Rejected. Labs are where milestone feedback happens; please arrange a catch-up with Lina Al-Masri."),
            ("zaid", "Recommended", "My car broke down on the airport road on my way to the Saturday lab. I messaged the group at 09:40.", null,
                "Reported before the start time; plausible. Recommend accepting.", null),
            ("leen", "Submitted", "I had the flu with a high temperature. I will upload the doctor's note when I receive it.", null, null, null),
        ]);
        await Assignments(cohortB, "lina", TasksB, OrderB);
        await Report(cohortB, TasksB, OrderB, Day(2026, 11, 1), Day(2026, 11, 30),
            "Milestones 1 and 2 are complete for nine students. The evidence-evaluation drill had full participation and grew the Initiative Garden.",
            "Kareem Nasser still owes the baseline revision and has three absences. Yousef Al-Tarawneh withdrew to start a full-time role; his seat went to the waiting list.",
            "Pair Kareem with Laith Al-Ajlouni for the RAG milestone; onboard the new student with the catch-up task.");
    }

    private async Task SeedInitiativeE()
    {
        cohortE = await MakeInitiative(green, "samer", new(
            "Environmental Field Leadership Program — Winter 2026/27", "Environment and Conservation",
            "Develop young environmental leaders who can plan safe fieldwork, collect reliable ecological data and turn it into practical conservation recommendations.",
            "An 11-week in-person program at the Green Horizons Field Centre in Ajloun, with field workshops and a two-day conservation camp in the Dibeen Forest Reserve.",
            "Saturday field workshops (09:00–13:00) cover safety, biodiversity surveys, water monitoring and data analysis. The program culminates in the Dibeen Forest Conservation and Field-Learning Camp on 7–8 January, followed by a research report for the reserve management.",
            Day(2026, 11, 14), Day(2027, 1, 30), Day(2026, 10, 15), Day(2026, 11, 10), Day(2026, 10, 12), "In-person", "Young adults (18–30)", 15, FieldCentre,
            "Able to walk 8 km on uneven terrain. Interest in ecology or environmental science; no prior field experience required.",
            "Attend at least four of the five field workshops, complete the camp's required sessions, and have the field research report approved.",
            "assets/home-redesign/forest-hike.jpg",
            [("Field safety and survey methods", "Risk assessment, transects, quadrats.", Day(2026, 11, 14)),
             ("Water monitoring", "Sampling protocol and lab analysis.", Day(2026, 12, 12)),
             ("Dibeen field camp", "Two-day conservation camp.", Day(2027, 1, 7)),
             ("Research report", "Findings and recommendations for the reserve.", Day(2027, 1, 20))], "Ajloun"),
            TeamE, completed: false, row => [new InitiativeComponent
            {
                Id = campId.ToString(), ResourceId = campId.ToString(), Type = "Outdoor Activity", Planned = false, Publish = true,
                Title = "Dibeen Forest Conservation and Field-Learning Camp", Date = Day(2027, 1, 7).ToString("yyyy-MM-dd")
            }]);
        await Staff(cohortE, "ibrahim", "nadia", Day(2026, 11, 8), "Field Team — Winter 2026/27", "Environmental field leadership team");
        for (var i = 0; i < TeamE.Length; i++)
        {
            var key = TeamE[i];
            var joined = Day(Join(key).Year, Join(key).Month, Join(key).Day);
            var applied = joined < Day(2026, 10, 16) ? Day(2026, 10, 16 + i) : joined.AddDays(1);
            await Admit(cohortE, key, applied, Day(2026, 11, 9).AddDays(i % 2), "InPerson", acceptedBy: i % 2 == 0 ? "nadia" : null);
        }
        var titles = new[] { "Orientation and field safety", "Biodiversity survey methods", "Transect survey practice at the Field Centre plots",
            "Water quality sampling lab", "Data analysis and mapping workshop", "Pre-camp briefing and equipment check", "Findings presentation and reflection",
            "Closing ceremony and certificates" };
        var days = new[] { Day(2026, 11, 14), Day(2026, 11, 28), Day(2026, 12, 5), Day(2026, 12, 12), Day(2026, 12, 26), Day(2027, 1, 2), Day(2027, 1, 16), Day(2027, 1, 30) };
        await Sessions(cohortE, days.Select((day, i) => new SessionSpec(day, 9, 13, titles[i], "InPerson", FieldCentre,
            "Wear closed shoes and bring water. Field equipment is provided.")));
        var forced = new Dictionary<string, int[]> { ["majd"] = [1], ["qais"] = [2], ["mustafa"] = [3] };
        await Attendance(cohortE, (_, _) => true, (key, session) =>
            forced.TryGetValue(key, out var list) && list.Contains(cohortE.Sessions.IndexOf(session)) ? "Absent" : null);
        await Excuses(cohortE,
        [
            ("majd", "Accepted", "I had a university field trip with the Faculty of Agriculture on the same day. The faculty letter is attached.", "faculty-field-trip-letter.pdf",
                "Official faculty letter. Recommend accepting.", "Accepted. Please review the survey methods handout before the transect practice."),
            ("qais", "Rejected", "I was busy that morning.", null, "No specific reason was given. Recommend rejecting.",
                "Rejected. The transect practice is required for the camp; please contact Dr. Ibrahim Al-Sharif about a make-up session."),
            ("mustafa", "Submitted", "My younger brother was ill and I had to stay with him at home.", null, null, null),
        ]);
        await Assignments(cohortE, "ibrahim", TasksE, TeamE);
        await Report(cohortE, TasksE, TeamE, Day(2026, 11, 14), Day(2026, 12, 15),
            "Strong start: every participant completed the safety plan and most delivered high-quality transect data.",
            "Qais Shdeifat's survey submission was rejected and he missed the transect practice. Majd Al-Rifai cancelled his camp place.",
            "Arrange a make-up transect session for Qais before the camp; offer Majd an alternative field task.");
    }

    private async Task SeedSpringInitiative()
    {
        var spring = await MakeInitiative(nebras, "rania", new(
            "UI/UX Design Fundamentals — Spring 2027", "Product Design",
            "Introduce user research, interaction design and prototyping to aspiring designers and developers.",
            "A 12-week hybrid course on user research, wireframing, Figma prototyping and usability testing, ending with a portfolio case study.",
            "Weekly online sessions and three in-person usability-testing labs at Nebras Academy.",
            Day(2027, 3, 7), Day(2027, 5, 27), Day(2026, 12, 1), Day(2027, 2, 20), Day(2026, 11, 30), "Hybrid", "Young adults (18–30)", 16, NebrasLab,
            "No design experience required. A laptop able to run Figma in the browser.",
            "Attend at least 80% of sessions and complete the portfolio case study.", "assets/home-redesign/pottery-workshop.jpg",
            [("User research", "Interviews and personas.", Day(2027, 3, 7)), ("Prototyping", "Figma wireframes to high fidelity.", Day(2027, 4, 4)),
             ("Usability testing", "Plan, run and report a test.", Day(2027, 5, 2))]), [], completed: false);
        springUx = spring.Row;
        springUxTerms = spring.Terms;
        foreach (var (key, day) in new[] { ("anas", Day(2026, 12, 8)), ("ghaida", Day(2026, 12, 12)), ("yousef", Day(2026, 12, 15)) })
        {
            var at = At(day, 21, 10);
            var application = await Save(new InitiativeApplication
            {
                PublicId = Guid.NewGuid(), InitiativeId = springUx.Id, PersonId = P(key).Id, AttemptNo = 1, TermsRevisionId = springUxTerms.Id,
                ParticipationMode = key == "anas" ? "InPerson" : null, Status = "Pending", SubmittedAtUtc = at, ConsentAtUtc = at,
                WithdrawalCutoffAtUtc = springUxTerms.StartsAtUtc.AddDays(-5), CreatedAtUtc = at
            });
            Audit(ApplicationKind, application.Id, P(key).Id, "Student", "Applied", null, "Pending", at);
        }
        await db.SaveChangesAsync(ct);
    }

    private async Task Rejected(Cohort cohort, string key, DateOnly applied, DateOnly decided, string reason)
    {
        var at = At(applied, 20);
        var decidedAt = At(decided, 12);
        var application = await Save(new InitiativeApplication
        {
            PublicId = Guid.NewGuid(), InitiativeId = cohort.Row.Id, PersonId = P(key).Id, AttemptNo = 1, TermsRevisionId = cohort.Terms.Id,
            ParticipationMode = "Online", Status = "Rejected", SubmittedAtUtc = at, ConsentAtUtc = at, EndedAtUtc = decidedAt,
            EndReason = "Rejected", WithdrawalCutoffAtUtc = cohort.Terms.StartsAtUtc.AddDays(-5), CreatedAtUtc = at
        });
        Audit(ApplicationKind, application.Id, P(key).Id, "Student", "Applied", null, "Pending", at);
        Audit(ApplicationKind, application.Id, cohort.Rep.Id, "Representative", "Rejected", "Pending", "Rejected", decidedAt, reason: reason);
        Notify(P(key).Id, ApplicationKind, application.Id, "initiative.application.decision", decidedAt, read: true, status: "Rejected");
    }

    private async Task<InitiativeApplication> Waitlisted(Cohort cohort, string key, DateOnly applied, DateTime? offeredAt, DateTime? acceptedAt)
    {
        var at = At(applied, 19, 30);
        // Applications wait as Pending until the cohort is full, then join the waiting list.
        var queued = At(Day(2026, 10, 2), 12);
        var application = await Save(new InitiativeApplication
        {
            PublicId = Guid.NewGuid(), InitiativeId = cohort.Row.Id, PersonId = P(key).Id, AttemptNo = 1, TermsRevisionId = cohort.Terms.Id,
            ParticipationMode = null, Status = acceptedAt is null ? "Queued" : "Accepted", SubmittedAtUtc = at, ConsentAtUtc = at,
            QueuedAtUtc = queued, OfferedAtUtc = offeredAt, OfferExpiresAtUtc = offeredAt?.AddHours(48),
            OfferRespondedAtUtc = acceptedAt, AcceptedAtUtc = acceptedAt, WithdrawalCutoffAtUtc = cohort.Terms.StartsAtUtc.AddDays(-5), CreatedAtUtc = at
        });
        Audit(ApplicationKind, application.Id, P(key).Id, "Student", "Applied", null, "Pending", at);
        Audit(ApplicationKind, application.Id, cohort.Rep.Id, "Representative", "Queued", "Pending", "Queued", queued,
            reason: "All ten seats are filled; added to the waiting list in application order.");
        Notify(P(key).Id, ApplicationKind, application.Id, "initiative.application.decision", queued, read: true, status: "Queued");
        if (offeredAt is { } offered)
        {
            // Seat offers are made by the waiting-list sweep, which has no human actor.
            db.Add(new AuditEvent { ActorPersonId = null, ActorCapacity = "System", ResourceKind = ApplicationKind, ResourceId = application.Id,
                Action = "Offered", BeforeStatus = "Queued", AfterStatus = "Offered", AtUtc = offered, CreatedAtUtc = offered });
            Notify(P(key).Id, ApplicationKind, application.Id, "initiative.application.decision", offered, read: true, status: "Offered");
        }
        if (acceptedAt is { } accepted)
        {
            Audit(ApplicationKind, application.Id, P(key).Id, "Student", "OfferAccepted", "Offered", "Accepted", accepted);
            Notify(P(key).Id, ApplicationKind, application.Id, "initiative.application.decision", accepted, read: true, status: "Accepted");
        }
        await db.SaveChangesAsync(ct);
        return application;
    }

    // ───────────────────────────── Operational reports ─────────────────────────────

    private async Task Report(Cohort cohort, TaskPlan[] plans, string[] order, DateOnly from, DateOnly to,
        string observations, string issues, string recommendations)
    {
        var codes = plans.SelectMany(plan => order.Where(key => cohort.Outcomes.ContainsKey($"{plan.Key}:{key}"))
            .Select(key => cohort.Outcomes[$"{plan.Key}:{key}"])).ToArray();
        var submitted = codes.Count(code => code is "S" or "L" or "A" or "R" or "N" or "Q" or "X");
        var metrics = new
        {
            assignments = plans.Length, assignedTasks = codes.Length, submittedTasks = submitted,
            approvedTasks = codes.Count(code => code is "A" or "R"), pendingReviews = codes.Count(code => code is "S" or "L" or "Q"),
            needsRevision = codes.Count(code => code == "N"), rejected = codes.Count(code => code == "X"),
            overdue = cohort.Tasks.Zip(plans).Sum(pair => pair.First.DueAtUtc < now ? order.Count(key =>
                cohort.Outcomes.GetValueOrDefault($"{pair.Second.Key}:{key}") is "O" or "P" or "N") : 0),
            cancelled = 0, physicalReceipts = cohort.Row.InstitutionId == green.Id ? 2 : 0, awaitingReceipt = 0
        };
        var sessions = cohort.Sessions.Where(row => row.EndsAtUtc <= now).Select(row => row.Id).ToArray();
        var records = await db.Attendance.Where(row => sessions.Contains(row.SessionId)).Select(row => row.Status).ToListAsync(ct);
        var at = At(to, 17).AddDays(1);
        if (at > now) at = now.AddHours(-6);
        var body = JsonSerializer.Serialize(new { observations, issues, recommendations }, Json);
        var supervisorReport = await Save(new OperationalReport
        {
            PublicId = Guid.NewGuid(), Kind = "InitiativeSupervisor", InitiativeId = cohort.Row.Id, AuthorPersonId = cohort.SupervisorPerson.Id,
            PeriodStartDate = from, PeriodEndDate = to, Status = "Submitted", SubmittedAtUtc = at, CreatedAtUtc = at.AddHours(-3), BodyJson = body,
            MetricsSnapshotJson = JsonSerializer.Serialize(new
            {
                metrics, assignmentIds = cohort.Tasks.Select(task => task.PublicId), asOfUtc = at,
                participation = new { confirmedSessionRegistrations = records.Count, present = records.Count(s => s == "Present"),
                    late = records.Count(s => s == "Late"), absent = records.Count(s => s == "Absent"), acceptedExcuses = 0,
                    outdoorBookings = 0, outdoorAttendees = 0, outdoorCompletions = 0 }
            }, Json)
        });
        await Save(new OperationalReport
        {
            PublicId = Guid.NewGuid(), Kind = "Coach", GroupId = cohort.Group.Id, InitiativeId = cohort.Row.Id, AuthorPersonId = cohort.Coach.PersonId!.Value,
            PeriodStartDate = from, PeriodEndDate = to, Status = "Submitted", SubmittedAtUtc = at.AddHours(-20), CreatedAtUtc = at.AddDays(-1),
            IncludedInReportId = supervisorReport.Id, ReviewedByPersonId = cohort.SupervisorPerson.Id, ReviewedAtUtc = at.AddHours(-2),
            BodyJson = JsonSerializer.Serialize(new
            {
                observations = "Group progress: " + observations, issues = "Follow-up needed: " + issues,
                recommendations = "Coach plan: " + recommendations
            }, Json),
            MetricsSnapshotJson = JsonSerializer.Serialize(new { metrics, assignmentIds = cohort.Tasks.Select(task => task.PublicId), asOfUtc = at }, Json)
        });
    }
}
