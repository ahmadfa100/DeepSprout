using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;

namespace DeepSprout.Web.Services;

internal sealed partial class ShowcaseSeeder
{
    private sealed record SeedFile(string Name, string Mime, byte[] Bytes);

    private string AssetFolder => settings["ShowcaseSeed:Assets"] ??
        Path.GetFullPath(Path.Combine(environment.ContentRootPath, "..", "..", "tools", "showcase", "assets"));

    private static string Mime(string name) => Path.GetExtension(name).ToLowerInvariant() switch
    {
        ".pdf" => "application/pdf", ".png" => "image/png", ".jpg" or ".jpeg" => "image/jpeg", ".zip" => "application/zip",
        ".pptx" => "application/vnd.openxmlformats-officedocument.presentationml.presentation",
        ".webm" => "video/webm", ".mp4" => "video/mp4", _ => "text/plain"
    };

    private SeedFile Asset(string name, string? rename = null)
    {
        var path = Path.Combine(AssetFolder, name);
        if (!File.Exists(path))
            throw new FileNotFoundException("Run python tools/showcase/generate_assets.py to create the showcase assets.", path);
        return new(rename ?? name, Mime(name), File.ReadAllBytes(path));
    }

    // Stores the bytes through the same private storage used by real uploads.
    private async Task<(Domain.V5.SecureFile File, AssignmentFile Reference)> Store(SeedFile file, long owner, DateTime at, string purpose)
    {
        var upload = new AssignmentFiles.Upload(file.Name, file.Mime, file.Bytes, Convert.ToHexString(SHA256.HashData(file.Bytes)));
        var staged = await files.Store(upload, owner, at, ct, purpose);
        stored.Add(staged);
        db.Add(staged.File);
        await db.SaveChangesAsync(ct);
        return (staged.File, new AssignmentFile(staged.File.PublicId, file.Name, upload.Hash));
    }

    // A small, valid text PDF (Helvetica, A4) for reports, briefs and letters.
    private static byte[] Pdf(string title, string subtitle, params (string Heading, string Body)[] sections)
    {
        var lines = new List<(string Text, int Size, bool Bold)> { (title, 18, true), (subtitle, 11, false), ("", 11, false) };
        foreach (var (heading, body) in sections)
        {
            if (heading.Length > 0) lines.Add((heading, 13, true));
            foreach (var paragraph in body.Split('\n'))
            {
                foreach (var line in Wrap(paragraph, 92)) lines.Add((line, 11, false));
                lines.Add(("", 6, false));
            }
        }
        var pages = new List<string>();
        var page = new StringBuilder();
        double y = 790;
        foreach (var (text, size, bold) in lines)
        {
            if (y < 60)
            {
                pages.Add(page.ToString());
                page.Clear();
                y = 790;
            }
            if (text.Length > 0)
                page.Append($"BT /{(bold ? "F2" : "F1")} {size} Tf 56 {y:0} Td ({Escape(text)}) Tj ET\n");
            y -= size + 5;
        }
        pages.Add(page.ToString());

        var objects = new List<string>
        {
            "<< /Type /Catalog /Pages 2 0 R >>",
            $"<< /Type /Pages /Kids [{string.Join(" ", pages.Select((_, i) => $"{5 + i * 2} 0 R"))}] /Count {pages.Count} >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
            "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>"
        };
        foreach (var content in pages)
        {
            objects.Add($"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents {objects.Count + 2} 0 R >>");
            objects.Add($"<< /Length {Encoding.Latin1.GetByteCount(content)} >>\nstream\n{content}endstream");
        }
        var output = new StringBuilder("%PDF-1.4\n");
        var offsets = new List<int>();
        for (var i = 0; i < objects.Count; i++)
        {
            offsets.Add(Encoding.Latin1.GetByteCount(output.ToString()));
            output.Append($"{i + 1} 0 obj\n{objects[i]}\nendobj\n");
        }
        var xref = Encoding.Latin1.GetByteCount(output.ToString());
        output.Append($"xref\n0 {objects.Count + 1}\n0000000000 65535 f \n");
        foreach (var offset in offsets) output.Append($"{offset:D10} 00000 n \n");
        output.Append($"trailer\n<< /Size {objects.Count + 1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n");
        return Encoding.Latin1.GetBytes(output.ToString());
    }

    private static IEnumerable<string> Wrap(string text, int width)
    {
        var line = new StringBuilder();
        foreach (var word in text.Split(' ', StringSplitOptions.RemoveEmptyEntries))
        {
            if (line.Length + word.Length + 1 > width && line.Length > 0)
            {
                yield return line.ToString();
                line.Clear();
            }
            if (line.Length > 0) line.Append(' ');
            line.Append(word);
        }
        yield return line.ToString();
    }

    private static string Escape(string text)
    {
        var plain = text.Replace("—", "-").Replace("–", "-").Replace("’", "'").Replace("‘", "'").Replace("“", "\"")
            .Replace("”", "\"").Replace("·", "-").Replace("≥", ">=").Replace("≤", "<=").Replace("°", " deg").Replace("é", "e")
            .Replace("²", "2").Replace("…", "...");
        var safe = new string(plain.Select(c => c < 127 ? c : '?').ToArray());
        return safe.Replace("\\", "\\\\").Replace("(", "\\(").Replace(")", "\\)");
    }

    private static byte[] Zip(params (string Path, string Text)[] entries)
    {
        using var memory = new MemoryStream();
        using (var zip = new ZipArchive(memory, ZipArchiveMode.Create, leaveOpen: true))
            foreach (var (path, text) in entries)
            {
                using var writer = new StreamWriter(zip.CreateEntry(path, CompressionLevel.Optimal).Open(), new UTF8Encoding(false));
                writer.Write(text);
            }
        return memory.ToArray();
    }

    private static SeedFile Text(string name, string text) => new(name, "text/plain", new UTF8Encoding(false).GetBytes(text));

    private static string Slug(string name) => string.Concat(name.ToLowerInvariant()
        .Replace("dr. ", "").Replace("al-", "").Replace(' ', '-').Where(c => char.IsAsciiLetterOrDigit(c) || c == '-'));

    // Coach resources: committed assets, or briefs generated from the task itself.
    private SeedFile Resource(string name, TaskPlan task) => name switch
    {
        "brief" => new($"{task.Key.ToLowerInvariant()}-assignment-brief.pdf", "application/pdf", Pdf(task.Title, "Assignment brief",
            [("Instructions", task.Instructions), ("Learning objectives", string.Join("\n", task.Objectives.Select(o => "- " + o))),
             ("Required deliverables", string.Join("\n", task.Deliverables.Select(d => "- " + d))),
             ("Evaluation rubric", string.Join("\n", task.Rubric.Select(c => $"- {c.Title} ({c.Points:0} points): {c.Description}")))])),
        "technical-report-template" => new("technical-report-template.pdf", "application/pdf", Pdf("Technical Report Template",
            "Full-Stack Software Development - Nebras Academy",
            [("1. System overview", "Purpose, users and the main user journeys. Include one architecture diagram."),
             ("2. Data model", "Entities, relationships and the key constraints that protect data quality."),
             ("3. API surface", "Endpoints grouped by resource, with authentication requirements."),
             ("4. Security controls", "Authentication, authorization, validation, secrets and logging."),
             ("5. Architecture Decision Records", "Context - Decision - Consequences. At least two."),
             ("6. Known limitations and next steps", "Be honest and specific; prioritise by impact.")])),
        "responsible-ai-checklist" => new("responsible-ai-checklist.pdf", "application/pdf", Pdf("Responsible AI Assessment Checklist",
            "Applied Artificial Intelligence - Nebras Academy",
            [("Performance across groups", "Evaluate separately by language, region, channel or other relevant groups. Report the gap."),
             ("Failure modes", "List the top five ways the system can fail and the user impact of each."),
             ("Misuse", "How could the system be misused? Who could be harmed?"),
             ("Transparency", "How do users know they are interacting with an AI system and how it reached a result?"),
             ("Human oversight", "When does a human review, override or stop the system?")])),
        "final-delivery-guidelines" => new("final-delivery-guidelines.pdf", "application/pdf", Pdf("Final Project Delivery Guidelines",
            "Applied Artificial Intelligence - Demo Day 6 February",
            [("Report", "10-15 pages: problem, data, approach, evaluation, responsible AI, deployment."),
             ("Demo", "Five minutes, recorded in advance, with captions."),
             ("Code", "Reproducible: README, pinned dependencies, seeds, and a one-command run.")])),
        "water-sampling-protocol" => new("water-sampling-protocol.pdf", "application/pdf", Pdf("Stream Water Sampling Protocol",
            "Green Horizons Environmental Society - Field methods",
            [("Before sampling", "Rinse bottles three times with stream water. Label point, date, time and sampler."),
             ("Measurements", "Temperature and pH on site; dissolved oxygen within 15 minutes; turbidity and nitrate in the lab."),
             ("Safety", "Never sample alone. Stay out of flowing water above knee height. Wear gloves.")])),
        "starter-api-skeleton.zip" => new(name, "application/zip", Zip(
            ("BookstoreApi/Program.cs", "var builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllers();\n// TODO: add authentication, authorization and EF Core.\nvar app = builder.Build();\napp.MapControllers();\napp.Run();\n"),
            ("BookstoreApi/BookstoreApi.csproj", "<Project Sdk=\"Microsoft.NET.Sdk.Web\">\n  <PropertyGroup><TargetFramework>net9.0</TargetFramework><Nullable>enable</Nullable></PropertyGroup>\n</Project>\n"),
            ("README.md", "# Bookstore API starter\n\nImplement the endpoints described in the A3 brief. Do not commit secrets.\n"))),
        "baseline-model-starter.py" => Text(name, "\"\"\"Baseline text classifier starter for the AI program.\"\"\"\nimport pandas as pd\nfrom sklearn.model_selection import train_test_split\nfrom sklearn.pipeline import Pipeline\nfrom sklearn.feature_extraction.text import TfidfVectorizer\nfrom sklearn.linear_model import LogisticRegression\nfrom sklearn.metrics import classification_report\n\nSEED = 42\n\ndf = pd.read_csv(\"tickets.csv\")\ntrain, test = train_test_split(df, test_size=0.2, stratify=df[\"category\"], random_state=SEED)\nmodel = Pipeline([(\"tfidf\", TfidfVectorizer(ngram_range=(1, 2), min_df=2)), (\"clf\", LogisticRegression(max_iter=2000))])\nmodel.fit(train[\"text\"], train[\"category\"])\nprint(classification_report(test[\"category\"], model.predict(test[\"text\"])))\n"),
        "jordan-support-tickets-sample.csv" => Text(name, "ticket_id,channel,language,category,text\n10231,app,en,Billing,\"I was charged twice for the December invoice\"\n10232,web,ar,Account,\"لا أستطيع تسجيل الدخول بعد تغيير كلمة المرور\"\n10233,phone,en,Device fault,\"Router restarts every evening around 9pm\"\n10234,app,ar,Billing,\"أريد تفاصيل الفاتورة الأخيرة\"\n10235,web,en,Coverage,\"No signal in Jabal Amman since Monday\"\n"),
        "transect-datasheet.csv" => Text(name, "transect,quadrat,lat,lon,species,count,cover_percent,canopy_percent,notes\nB,1,,,,,,,\nB,2,,,,,,,\n"),
        _ => Asset(name)
    };

    // What a student hands in for each task, personalised with their name.
    private List<SeedFile> StudentFiles(string task, string key, int attempt)
    {
        var name = P(key).DisplayName;
        var slug = Slug(name);
        var variant = (Array.IndexOf(Accounts.Select(a => a.Key).ToArray(), key) + attempt) % 3;
        var suffix = attempt > 1 ? "-v2" : "";
        switch (task)
        {
            case "A2":
                return [Asset(new[] { "erd-bookstore-final.png", "erd-bookstore-revised.png", "erd-bookstore-final.png" }[variant], $"{slug}-bookstore-erd{suffix}.png"),
                    Text($"bookstore-schema{suffix}.sql", Schema(name)),
                    new($"design-rationale-{slug}{suffix}.pdf", "application/pdf", Pdf("Bookstore Database - Design Rationale", $"{name} - Full-Stack Software Development",
                        [("Normalization", "Every table is in third normal form. Authors and books have a many-to-many relationship resolved by BookAuthor, which also keeps AuthorOrder for the cover credit order. OrderLine stores UnitPrice at the time of purchase so later price changes do not alter historical orders."),
                         ("Keys and constraints", "Surrogate integer keys except on junction tables. UNIQUE on Book.ISBN and Customer.Email. CHECK (Quantity > 0) on OrderLine. Every foreign key is indexed."),
                         ("Considered denormalization", "Order.TotalAmount is stored for reporting and recalculated in the same transaction that changes order lines.")]))];
            case "A3":
                return [new($"{slug}-bookstore-api{suffix}.zip", "application/zip", ApiSource(name)),
                    new($"security-report-{slug}{suffix}.pdf", "application/pdf", Pdf("Bookstore API - Security Report", $"{name} - mapped to the OWASP API Security Top 10",
                        [("API1 Broken object level authorization", "GET /api/orders/{id} checks that the order belongs to the caller unless the caller has the Staff role."),
                         ("API2 Broken authentication", "JWT bearer tokens validated for issuer, audience, signature and lifetime; passwords hashed with ASP.NET Core Identity."),
                         ("API3 Excessive data exposure / mass assignment", "Separate input and output DTOs; entities are never bound or returned directly."),
                         ("API4 Rate limiting", "Fixed-window rate limiter on /auth/login: 5 attempts per minute per IP."),
                         ("Tests", "11 xUnit integration tests including forbidden and not-found cases. All passing.")]))];
            case "A4":
                var shots = new[] { "dashboard-desktop-sage.png", "dashboard-desktop-blue.png", "dashboard-desktop-dark.png" };
                var list = new List<SeedFile> { Asset(shots[variant], $"{slug}-dashboard-desktop.png"),
                    Asset(variant == 1 ? "dashboard-mobile-blue.png" : "dashboard-mobile-sage.png", $"{slug}-dashboard-mobile.png") };
                if (variant != 2) list.Add(Asset("dashboard-demo-walkthrough.webm", $"{slug}-dashboard-demo.webm"));
                return list;
            case "A5":
                return [new($"technical-report-{slug}.pdf", "application/pdf", Pdf("Bookstore Platform - Technical Report", $"{name} - December 2026",
                    [("1. System overview", "A web platform for an independent bookstore: customers browse and order books; staff manage stock and orders through an operations dashboard."),
                     ("2. Architecture", "React SPA -> ASP.NET Core 9 REST API -> SQL Server. Authentication with JWT bearer tokens; staff actions protected by a Staff policy."),
                     ("3. ADR-001: JWT instead of cookie sessions", "Context: the API serves a SPA and a future mobile app. Decision: stateless JWTs with 15-minute lifetime and refresh tokens. Consequences: simpler scaling; token revocation needs a deny list."),
                     ("4. ADR-002: Keyset paging for order history", "Context: customers with long histories. Decision: keyset paging on (PlacedAt, OrderId). Consequences: stable, fast pages; no jumping to arbitrary page numbers."),
                     ("5. Limitations", "No full-text search yet; email notifications are synchronous; dashboard charts are not yet available offline.")]))];
            case "B1":
                return [new($"dataset-audit-{slug}{suffix}.pdf", "application/pdf", Pdf("Dataset Audit and Problem Framing", $"{name} - Applied Artificial Intelligence",
                    [("Problem", "Route incoming Arabic and English support tickets to the right team within one minute, reducing manual triage time."),
                     ("Success metric", "Macro-F1 >= 0.80 on a held-out test set and less than 5% of tickets routed to the wrong team."),
                     ("Data quality", "18,400 tickets across 9 categories; largest class 31%, smallest 3.5%. 4.2% duplicates removed. A 100-row label review found 12% disagreement, mostly Billing vs Account."),
                     ("Privacy", "Phone numbers and national ID fragments appear in 6% of free-text fields; masked before modelling. Names are pseudonymised.")])),
                    Text($"data_quality_checks{suffix}.py", "import pandas as pd\n\ndf = pd.read_csv('tickets.csv')\nprint(df['category'].value_counts(normalize=True).round(3))\nprint('duplicates:', df.duplicated(subset=['text']).mean().round(3))\nprint('phone numbers:', df['text'].str.contains(r'07[789]\\d{7}').mean().round(3))\n")];
            case "B2":
                return [Text($"baseline_model_{slug.Replace('-', '_')}{suffix}.ipynb", Notebook(name)),
                    new($"baseline-results-{slug}{suffix}.pdf", "application/pdf", Pdf("Baseline Models - Results Summary", $"{name}",
                        [("Setup", "Stratified 80/20 split, seed 42. TF-IDF (1-2 grams) with logistic regression; LightGBM on the same features."),
                         ("Results", "Logistic regression macro-F1 0.78, LightGBM 0.76. Logistic regression trains 6x faster."),
                         ("Errors", "Most confusion between Billing and Account (shared vocabulary about payments and passwords)."),
                         ("Recommendation", "Take logistic regression forward as the baseline and add the ticket channel as a feature.")]))];
            case "B4":
                return [new($"{slug}-rag-assistant{suffix}.zip", "application/zip", RagSource(name)),
                    Asset("rag-assistant-demo.webm", $"{slug}-rag-demo{suffix}.webm"),
                    variant == 0 ? Asset("rag-project-presentation.pptx", $"{slug}-rag-results{suffix}.pptx") : Asset("rag-architecture-student.png", $"{slug}-rag-architecture{suffix}.png")];
            case "B5":
                return [new($"responsible-ai-assessment-{slug}.pdf", "application/pdf", Pdf("Responsible AI Assessment", $"{name} - Ticket routing assistant",
                    [("Disaggregated evaluation", "Macro-F1 0.81 for English tickets and 0.69 for Arabic tickets; recall for 'Device fault' is lowest in both languages."),
                     ("Risk register", "R1 Misrouted urgent outage tickets (likelihood medium, impact high) - mitigation: keyword override to the network team. R2 Lower Arabic accuracy - mitigation: human review below 0.6 confidence."),
                     ("Human oversight", "Agents can re-route any ticket; re-routing feedback is logged and reviewed weekly.")]))];
            case "E1":
                return [new($"risk-assessment-{slug}{suffix}.pdf", "application/pdf", Pdf("Field Safety and Risk Assessment", $"{name} - Dibeen Forest field camp",
                    [("Hazards and controls", "Heat exhaustion (likely/moderate): water 3 L per person, shade breaks every 45 minutes, heat-index trigger at 32 deg C.\nSlips on wadi rocks (possible/moderate): boots with grip, no sampling above knee-deep water.\nGetting separated (unlikely/high): buddy system, whistle per person, team radio channel 4."),
                     ("Emergency procedure", "First aider: team leader. Nearest hospital: Jerash Government Hospital, about 25 minutes. Reserve ranger station on the radio if mobile coverage is lost."),
                     ("Declaration", "I have read the camp safety briefing and will follow the instructions of the field supervisor.")]))];
            case "E2":
                var photos = new[] { "field-transect-plot-b.png", "field-stream-sampling.png", "field-reforestation-planting.png" };
                return [Text($"transect-b-{slug}{suffix}.csv", Transect(key)), Asset(photos[variant], $"{slug}-quadrat-{variant + 2}.png"),
                    Asset("field-transect-plot-b.png", $"{slug}-quadrat-{variant + 5}.png")];
            case "E3":
                return [new($"water-quality-{slug}.pdf", "application/pdf", Pdf("Stream Water Quality Report", $"{name} - Green Horizons field program",
                    [("Results", "Point C1 (upstream): 14.2 deg C, pH 7.6, DO 8.9 mg/L, turbidity 3 NTU, nitrate 2.1 mg/L.\nPoint C2: 14.8 deg C, pH 7.5, DO 8.1 mg/L, turbidity 5 NTU, nitrate 3.4 mg/L.\nPoint C3 (below picnic area): 15.3 deg C, pH 7.4, DO 7.6 mg/L, turbidity 11 NTU, nitrate 5.8 mg/L."),
                     ("Comparison", "All points are within the national surface-water limits for pH and nitrate; turbidity at C3 is the highest and follows the trail crossing."),
                     ("Interpretation", "The downstream drop in dissolved oxygen and rise in nitrate are consistent with organic waste from the picnic area.")])),
                    Text($"water-measurements-{slug}.csv", "point,temp_c,ph,do_mg_l,turbidity_ntu,nitrate_mg_l\nC1,14.2,7.6,8.9,3,2.1\nC2,14.8,7.5,8.1,5,3.4\nC3,15.3,7.4,7.6,11,5.8\n")];
            case "H2a" or "H2b" or "H2c":
                return [new($"{task.ToLowerInvariant()}-{slug}.pdf", "application/pdf", Pdf(task == "H2c" ? "Analytics Case Study" : "Analysis Summary", $"{name} - Data Analytics with Python",
                    [("Summary", "Findings, charts and the notebook are included in this submission.")]))];
            default:
                return [];
        }
    }

    private static string Schema(string author) => $"""
        -- Bookstore schema. Author: {author}
        CREATE TABLE dbo.Publisher (PublisherId int IDENTITY PRIMARY KEY, Name nvarchar(200) NOT NULL UNIQUE);
        CREATE TABLE dbo.Author (AuthorId int IDENTITY PRIMARY KEY, FullName nvarchar(200) NOT NULL);
        CREATE TABLE dbo.Book (BookId int IDENTITY PRIMARY KEY, ISBN char(13) NOT NULL UNIQUE, Title nvarchar(300) NOT NULL,
            PublisherId int NOT NULL REFERENCES dbo.Publisher(PublisherId), Price decimal(10,2) NOT NULL CHECK (Price >= 0));
        CREATE TABLE dbo.BookAuthor (BookId int NOT NULL REFERENCES dbo.Book(BookId), AuthorId int NOT NULL REFERENCES dbo.Author(AuthorId),
            AuthorOrder tinyint NOT NULL, PRIMARY KEY (BookId, AuthorId));
        CREATE TABLE dbo.Customer (CustomerId int IDENTITY PRIMARY KEY, FullName nvarchar(200) NOT NULL, Email nvarchar(320) NOT NULL UNIQUE,
            CreatedAt datetime2 NOT NULL DEFAULT SYSUTCDATETIME());
        CREATE TABLE dbo.Address (AddressId int IDENTITY PRIMARY KEY, CustomerId int NOT NULL REFERENCES dbo.Customer(CustomerId),
            City nvarchar(120) NOT NULL, Street nvarchar(300) NOT NULL, IsDefault bit NOT NULL DEFAULT 0);
        CREATE TABLE dbo.[Order] (OrderId int IDENTITY PRIMARY KEY, CustomerId int NOT NULL REFERENCES dbo.Customer(CustomerId),
            AddressId int NOT NULL REFERENCES dbo.Address(AddressId), Status nvarchar(20) NOT NULL, PlacedAt datetime2 NOT NULL);
        CREATE TABLE dbo.OrderLine (OrderId int NOT NULL REFERENCES dbo.[Order](OrderId), LineNo smallint NOT NULL,
            BookId int NOT NULL REFERENCES dbo.Book(BookId), Quantity int NOT NULL CHECK (Quantity > 0), UnitPrice decimal(10,2) NOT NULL,
            PRIMARY KEY (OrderId, LineNo));
        CREATE INDEX IX_Order_Customer_PlacedAt ON dbo.[Order](CustomerId, PlacedAt DESC);
        """;

    private static byte[] ApiSource(string author) => Zip(
        ("BookstoreApi/Program.cs", $"// Bookstore API - {author}\nusing Microsoft.AspNetCore.Authentication.JwtBearer;\n\nvar builder = WebApplication.CreateBuilder(args);\nbuilder.Services.AddControllers();\nbuilder.Services.AddProblemDetails();\nbuilder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme).AddJwtBearer();\nbuilder.Services.AddAuthorization(o => o.AddPolicy(\"StaffOnly\", p => p.RequireRole(\"Staff\")));\nbuilder.Services.AddRateLimiter(_ => {{ }});\nvar app = builder.Build();\napp.UseExceptionHandler();\napp.UseAuthentication();\napp.UseAuthorization();\napp.MapControllers();\napp.Run();\n"),
        ("BookstoreApi/Controllers/OrdersController.cs", "[ApiController]\n[Route(\"api/orders\")]\n[Authorize]\npublic sealed class OrdersController(BookstoreDb db) : ControllerBase\n{\n    [HttpGet(\"{id:int}\")]\n    public async Task<ActionResult<OrderDto>> Get(int id, CancellationToken ct)\n    {\n        var order = await db.Orders.Where(o => o.OrderId == id).Select(OrderDto.Projection).SingleOrDefaultAsync(ct);\n        if (order is null) return NotFound();\n        if (order.CustomerId != User.CustomerId() && !User.IsInRole(\"Staff\")) return Forbid();\n        return order;\n    }\n\n    [HttpDelete(\"{id:int}\")]\n    [Authorize(Policy = \"StaffOnly\")]\n    public async Task<IActionResult> Delete(int id, CancellationToken ct) => await db.Orders.Where(o => o.OrderId == id).ExecuteDeleteAsync(ct) == 1 ? NoContent() : NotFound();\n}\n"),
        ("BookstoreApi/Dtos/CreateOrderDto.cs", "public sealed record CreateOrderDto([Required] int AddressId, [MinLength(1)] List<OrderLineDto> Lines);\npublic sealed record OrderLineDto([Range(1, int.MaxValue)] int BookId, [Range(1, 50)] int Quantity);\n"),
        ("BookstoreApi.Tests/OrdersTests.cs", "public sealed class OrdersTests(ApiFactory api) : IClassFixture<ApiFactory>\n{\n    [Fact] public async Task Customer_cannot_read_another_customers_order() => Assert.Equal(HttpStatusCode.Forbidden, (await api.AsCustomer(2).GetAsync(\"/api/orders/1\")).StatusCode);\n    [Fact] public async Task Customer_cannot_delete_orders() => Assert.Equal(HttpStatusCode.Forbidden, (await api.AsCustomer(1).DeleteAsync(\"/api/orders/1\")).StatusCode);\n    [Fact] public async Task Staff_can_delete_orders() => Assert.Equal(HttpStatusCode.NoContent, (await api.AsStaff().DeleteAsync(\"/api/orders/3\")).StatusCode);\n}\n"),
        ("README.md", $"# Bookstore API\n\nAuthor: {author}\n\n```\ndotnet user-secrets set Jwt:SigningKey <key>\ndotnet test\ndotnet run --project BookstoreApi\n```\n"));

    private static byte[] RagSource(string author) => Zip(
        ("rag_assistant/ingest.py", $"\"\"\"Index policy documents. Author: {author}\"\"\"\nfrom pathlib import Path\nfrom sentence_transformers import SentenceTransformer\nimport faiss, json\n\nmodel = SentenceTransformer('intfloat/multilingual-e5-base')\nchunks = []\nfor pdf in Path('documents').glob('*.pdf'):\n    for page_no, text in read_pages(pdf):\n        for chunk in split_by_headings(text, max_tokens=512, overlap=64):\n            chunks.append({{'source': pdf.name, 'page': page_no, 'text': chunk}})\nvectors = model.encode(['passage: ' + c['text'] for c in chunks], normalize_embeddings=True)\nindex = faiss.IndexFlatIP(vectors.shape[1]); index.add(vectors)\nfaiss.write_index(index, 'index.faiss'); Path('chunks.json').write_text(json.dumps(chunks))\n"),
        ("rag_assistant/app.py", "from fastapi import FastAPI\nfrom retrieval import retrieve, answer\n\napp = FastAPI()\n\n@app.get('/ask')\ndef ask(q: str):\n    passages = retrieve(q, k=20, rerank_to=5)\n    if not passages or passages[0].score < 0.35:\n        return {'answer': 'I could not find this in the documents.', 'sources': []}\n    return answer(q, passages)\n"),
        ("evaluation/questions.csv", "id,question,expected_source,in_scope\n1,How many absences are allowed per course?,attendance-policy.pdf p.3,yes\n2,Can I defer an exam for medical reasons?,exams-policy.pdf p.5,yes\n3,What is the weather in Aqaba today?,,no\n"),
        ("evaluation/results.md", "| Metric | Value |\n|---|---|\n| Recall@5 | 0.88 |\n| Faithful answers | 23 / 25 |\n| Correct refusals | 4 / 4 |\n"),
        ("README.md", $"# Course-Policy Assistant\n\nAuthor: {author}\n\nSet OPENAI_API_KEY in the environment (never in code), then:\n\n```\npython rag_assistant/ingest.py\nuvicorn rag_assistant.app:app\n```\n"));

    private static string Notebook(string author) => """
        {"cells":[{"cell_type":"markdown","metadata":{},"source":["# Baseline ticket classifier\n","Author: AUTHOR"]},
        {"cell_type":"code","execution_count":1,"metadata":{},"outputs":[],"source":["SEED = 42\n","from sklearn.pipeline import Pipeline\n","from sklearn.feature_extraction.text import TfidfVectorizer\n","from sklearn.linear_model import LogisticRegression"]},
        {"cell_type":"code","execution_count":2,"metadata":{},"outputs":[{"name":"stdout","output_type":"stream","text":["macro-F1 (test): 0.78\n","accuracy (test): 0.84\n"]}],"source":["model = Pipeline([('tfidf', TfidfVectorizer(ngram_range=(1, 2))), ('clf', LogisticRegression(max_iter=2000))])\n","model.fit(X_train, y_train)\n","report(model, X_test, y_test)"]}],
        "metadata":{"kernelspec":{"display_name":"Python 3","language":"python","name":"python3"}},"nbformat":4,"nbformat_minor":5}
        """.Replace("AUTHOR", author);

    private string Transect(string key)
    {
        var rows = new StringBuilder("transect,quadrat,lat,lon,species,count,cover_percent,canopy_percent,notes\n");
        var species = new[] { "Quercus calliprinos", "Pinus halepensis", "Pistacia palaestina", "Arbutus andrachne", "Salvia fruticosa" };
        for (var q = 1; q <= 10; q++)
            rows.Append($"B,{q},32.{2380 + q * 3},35.{8710 + q * 4},{species[(q + key.Length) % species.Length]},{2 + (q * 7 + key.Length) % 9},{20 + (q * 13) % 50},{38 + (q * 11) % 34},\n");
        return rows.ToString();
    }
}
