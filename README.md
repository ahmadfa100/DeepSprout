<div align="center">

<img src="docs/assets/readme/animated/hero.svg" alt="Animated DeepSprout banner: a fast phone feed slows down while a sprout grows next to the words Less scrolling. More living." width="100%">

<p>
  <img src="https://img.shields.io/badge/.NET-10-512BD4?logo=dotnet&logoColor=white" alt=".NET 10">
  <img src="https://img.shields.io/badge/ASP.NET%20Core-MVC-173C33" alt="ASP.NET Core MVC">
  <img src="https://img.shields.io/badge/SQL%20Server-63%20tables-CC2927?logo=microsoftsqlserver&logoColor=white" alt="SQL Server, 63 tables">
  <img src="https://img.shields.io/badge/EF%20Core-10-305B48" alt="EF Core 10">
  <img src="https://img.shields.io/badge/AI-local%20LLM%20(Ollama)-168557" alt="Local LLM with Ollama">
  <img src="https://img.shields.io/badge/Orange%20Coding%20Academy-graduation%20project-F58220" alt="Orange Coding Academy graduation project">
</p>

**A digital wellbeing platform that helps young people reclaim attention from compulsive short-form feeds,<br>and turn that time into meaningful practice and real-world participation.**

[📘 Graduation documentation (PDF)](docs/graduation/DeepSprout_Graduation_Documentation.pdf) ·
[📝 Word version](docs/graduation/DeepSprout_Graduation_Documentation.docx) ·
[🧩 UML & diagrams](#-uml-gallery) ·
[🖼️ Screenshots](docs/graduation/screenshots) ·
[🚀 Run it](#-run-locally)

</div>

---

## 📌 Contents

- [Why DeepSprout](#-why-deepsprout)
- [The DeepSprout loop](#-the-deepsprout-loop)
- [Product tour](#-product-tour)
- [What the platform does](#-what-the-platform-does)
- [Six roles, one identity](#-six-roles-one-identity)
- [Architecture](#-architecture)
- [UML gallery](#-uml-gallery)
- [Database](#-database)
- [Technology stack](#-technology-stack)
- [Run locally](#-run-locally)
- [Testing and quality](#-testing-and-quality)
- [Project timeline](#-project-timeline)
- [Repository structure](#-repository-structure)
- [Status and roadmap](#-status-and-roadmap)
- [Graduation project](#-graduation-project)
- [Contributing and license](#-contributing-and-license)

## 🌱 Why DeepSprout

Short-form feeds are built for endless, low-effort consumption: infinite scroll, autoplay and personalised recommendations.

| | |
| --- | --- |
| **11%** of adolescents showed problematic social media use in 2022, up from 7% in 2018 | [WHO Europe, Sept 2024](https://www.who.int/europe/news-room/25-09-2024-teens--screens-and-mental-health) |
| **Attention and self-control** are the cognitive domains most affected by short-video addiction (23 studies) | [Systematic review, 2026](https://researchspace.bathspa.ac.uk/17592/) |
| **92.5%** of Jordan’s population is online, with 6.45 million social media identities | [DataReportal, Digital 2025: Jordan](https://datareportal.com/reports/digital-2025-jordan) |

Screen-time counters and app blockers measure or forbid usage, but they don’t rebuild the ability the feed erodes, and they offer nothing to do instead. DeepSprout combines a **personal Recovery Journey** with **server-scored attention practices**, an **honest, evidence-based Garden**, and **real programs from verified Institutions**. It is neither a clinical treatment nor a general habit tracker.

## 🔁 The DeepSprout loop

<p align="center"><img src="docs/assets/readme/animated/loop.svg" alt="Animated loop: Notice, Plan, Practise, Review, Grow" width="85%"></p>

> A registration is not attendance, attendance is not completion, and a self-report is never shown as a system-scored result.

## 🎬 Product tour

<p align="center"><img src="docs/assets/readme/animated/product-tour.gif" alt="Animated tour of real DeepSprout screens: member home, Roadmap, Activities, Garden, Explore, Digital Shield, and the Institution, Supervisor, Coach and Student workspaces" width="90%"></p>

<p align="center"><sub>Real screens captured from the running application with the showcase dataset (fictional people on reserved <code>.test</code> domains).</sub></p>

## ✨ What the platform does

| Area | What it does | Status |
| --- | --- | --- |
| **Onboarding with Azm** | Meet Azm, six quick questions, the HeroReels story, then Home at Journey Level 1 with a Week 1 preview | ✅ SQL |
| **Recovery Plan** | Continuous journey of 28-day cycles, four weeks each, weekly and final reviews, Next Cycle or Maintenance | ✅ SQL |
| **Meaningful Practices** | Depth Practice, Listening & Recall, Visual Observation & Analysis, Reasoning & Digital Judgment; pinned versions, server scoring, difficulty 1–3 per family | ✅ SQL |
| **Offline Routine** | Small personal real-world commitments, recorded as self-report | ✅ SQL |
| **Personal Garden & Insights** | Four trees and decorations grown only from eligible evidence; source-labelled progress | ✅ SQL (thresholds pending approval) |
| **Explore** | Initiatives and Outdoor Activities from verified Institutions; applications, bookings, waiting lists, seat offers | ✅ SQL |
| **Community** | Posts, comments, likes, bookmarks, reports and Admin moderation | ✅ SQL |
| **Partner workspaces** | Institution, Coach, Supervisor, Student and Admin workspaces at clean `/workspaces/{area}/{page}` URLs | ✅ SQL |
| **Notifications** | In-app inbox, Web Push and email through an outbox | ✅ |
| **Azm AI companion** | Chat and voice on a local LLM (`qwen3.5:4b` via Ollama), role-scoped tools, reminders | ✅ local |
| **Digital Shield** | Chrome extension: website protection and usage reminders, HTTPS pairing after consent | 🟡 local install |
| **Plans** | Free core forever; Plus and Organization plans with Stripe and JoPACC/CliQ sandboxes | 🟡 sandbox, enforcement off |

<table>
  <tr>
    <td width="50%"><img src="docs/graduation/screenshots/11-recovery-plan.jpg" alt="Roadmap page with the active cycle and today’s practice"><p align="center"><sub><b>Roadmap</b>: the active cycle and today’s practice</sub></p></td>
    <td width="50%"><img src="docs/graduation/screenshots/13-garden.jpg" alt="My Garden page with four groves of trees"><p align="center"><sub><b>My Garden</b>: growth from verified evidence</sub></p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/graduation/screenshots/15-explore.jpg" alt="Explore page with live Initiatives and Outdoor Activities"><p align="center"><sub><b>Explore</b>: real programs from verified Institutions</sub></p></td>
    <td width="50%"><img src="docs/graduation/screenshots/17-shield.jpg" alt="Digital Shield page with distracting sites and a focus timer"><p align="center"><sub><b>Digital Shield</b>: focus sessions in Chrome</sub></p></td>
  </tr>
</table>

## 👥 Six roles, one identity

Every person has **one account**; roles are granted per resource and checked on the server. Switching workspace never grants a role.

| Role | Main job | Workspace |
| --- | --- | --- |
| **Individual** | Follows the Recovery Journey, practises, explores programs | Home, Roadmap, Activities, Shield, Garden, Insights, Explore, Community |
| **Institution Representative** | Publishes Initiatives and Outdoor Activities, admits applicants, appoints staff | `/workspaces/organization/*` |
| **Coach** | Runs groups, assigns tasks, reviews with a rubric | `/workspaces/mentor/*` |
| **Supervisor** | Records attendance (QR or manual), decides excuses, writes reports | `/workspaces/supervisor/*` |
| **Invited Student** | Completes group tasks; can upgrade to Individual with the same identity | `/workspaces/student/*` |
| **Platform Admin** | Verifies Institutions, moderates Community, audits and exports | `/workspaces/admin/*` |

<table>
  <tr>
    <td width="50%"><img src="docs/graduation/screenshots/20-institution-dashboard.jpg" alt="Institution dashboard"><p align="center"><sub><b>Institution dashboard</b></sub></p></td>
    <td width="50%"><img src="docs/graduation/screenshots/30-supervisor-dashboard.jpg" alt="Supervisor dashboard"><p align="center"><sub><b>Supervisor dashboard</b></sub></p></td>
  </tr>
  <tr>
    <td width="50%"><img src="docs/graduation/screenshots/40-coach-dashboard.jpg" alt="Coach dashboard"><p align="center"><sub><b>Coach dashboard</b></sub></p></td>
    <td width="50%"><img src="docs/graduation/screenshots/51-student-tasks.jpg" alt="Student My Tasks page"><p align="center"><sub><b>Student: My Tasks</b></sub></p></td>
  </tr>
</table>

## 🏗️ Architecture

<p align="center"><img src="docs/graduation/diagrams/fig-architecture.png" alt="Three-tier architecture: client tier, ASP.NET Core 10 MVC application tier, SQL Server data tier and external services" width="100%"></p>

DeepSprout is **one ASP.NET Core 10 MVC solution** with four projects:

- **`DeepSprout.Web`**: 63 controller files (~300 endpoints), 67 Razor views, domain services, hosted workers, `wwwroot`
- **`DeepSprout.Domain`**: entities
- **`DeepSprout.Application`**: contracts and DTOs
- **`DeepSprout.Infrastructure`**: `DeepSproutV5DbContext` and EF Core migrations

Key decisions:

- 🎯 **Server-side scoring** against pinned practice versions.
- 🔒 **Capacity without triggers**: admission takes an `UPDLOCK` on the parent row inside a transaction.
- 📬 **Outbox** for notifications.
- 🔁 **Idempotent** commands and Stripe webhooks.
- 🧭 **Resource-scoped authorization** checked in every command.

## 🧩 UML gallery

<details open>
<summary><b>Use case diagram</b>: seven actors, three areas</summary>
<p align="center"><img src="docs/graduation/diagrams/fig-usecase.png" alt="UML use case diagram" width="100%"></p>
</details>

<details>
<summary><b>Activity diagram</b>: the 28-day Recovery Cycle</summary>
<p align="center"><img src="docs/graduation/diagrams/fig-activity.png" alt="UML activity diagram of the Recovery Cycle" width="90%"></p>
</details>

<details>
<summary><b>Workflow</b>: Institution Initiative across roles</summary>
<p align="center"><img src="docs/graduation/diagrams/fig-workflow.png" alt="Swimlane workflow of an Institution Initiative" width="100%"></p>
</details>

<details>
<summary><b>Sequence diagrams</b>: scored practice, Initiative application, Stripe subscription</summary>
<p align="center"><img src="docs/graduation/diagrams/fig-seq-practice.png" alt="Sequence diagram: submitting a scored practice" width="100%"></p>
<p align="center"><img src="docs/graduation/diagrams/fig-seq-apply.png" alt="Sequence diagram: applying to an Initiative" width="100%"></p>
<p align="center"><img src="docs/graduation/diagrams/fig-seq-billing.png" alt="Sequence diagram: Plus subscription with Stripe Sandbox" width="100%"></p>
</details>

<details>
<summary><b>State machines</b>: Initiative application and Recovery Cycle</summary>
<p align="center"><img src="docs/graduation/diagrams/fig-state-application.png" alt="State machine of an Initiative application" width="100%"></p>
<p align="center"><img src="docs/graduation/diagrams/fig-state-cycle.png" alt="State machine of a Recovery Cycle" width="100%"></p>
</details>

<details>
<summary><b>Class and deployment diagrams</b></summary>
<p align="center"><img src="docs/graduation/diagrams/fig-class.png" alt="UML class diagram of key controllers and services" width="100%"></p>
<p align="center"><img src="docs/graduation/diagrams/fig-deployment.png" alt="UML deployment diagram" width="100%"></p>
</details>

All diagram sources are SVG files in [`docs/graduation/diagrams`](docs/graduation/diagrams).

## 🗄️ Database

<p align="center"><img src="docs/graduation/diagrams/fig-schemas.png" alt="Database schemas and table counts" width="100%"></p>

The approved **v5-lean-5** model has 63 tables in 19 schemas, 847 columns, 156 single-column foreign keys, 130 CHECK constraints and **no triggers or stored procedures**. It was redesigned from an 87-table v4 model. Ownership checks moved into C# commands, and critical one-of-a-kind rules stay as filtered UNIQUE indexes.

<details>
<summary><b>Entity relationship diagram</b> (18 core entities)</summary>
<p align="center"><img src="docs/graduation/diagrams/fig-erd.png" alt="Entity relationship diagram of core entities" width="100%"></p>
</details>

Full data dictionary, ERDs per schema and validation: [`docs/architecture/database/v5-lean-design`](docs/architecture/database/v5-lean-design/README.md).

## 🧰 Technology stack

| Layer | Technology |
| --- | --- |
| Frontend | Razor views, HTML5, CSS3, vanilla JavaScript modules, Rive and SVG illustrations |
| Backend | ASP.NET Core 10 MVC, C#, hosted background services |
| Data | SQL Server, Entity Framework Core 10 |
| Identity | ASP.NET Core Identity, JWT cookie, Google and Facebook sign-in, OTP email codes |
| Payments | Stripe.net (Sandbox), JoPACC/CliQ client (Sandbox) |
| AI & media | Ollama (`qwen3.5:4b`, `qwen3-embedding:0.6b`), local audio service, Web Push (VAPID), MailKit, PDFsharp |
| Testing | Node test runner, Playwright, C# verification projects, GitHub Actions SQL smoke |

## 🚀 Run locally

**Prerequisites:** .NET 10 SDK, SQL Server 2022+, Node.js 20+ (tests). Ollama and Python 3.12 are optional and only needed for Azm.

```powershell
git clone https://github.com/ahmadfa100/DeepSprout.git
cd DeepSprout

# 1. Secrets stay out of source control (Development defaults to localhost / DeepSprout_Development)
dotnet user-secrets --project src/DeepSprout.Web set "Jwt:SigningKey" "<random 32+ byte value>"

# 2. Create the database (the app never migrates at start-up)
$env:DEEPSPROUT_V5_CONNECTION = "<same connection string>"
dotnet ef database update --project src/DeepSprout.Infrastructure --startup-project src/DeepSprout.Infrastructure --context DeepSproutV5DbContext

# 3. Optional: realistic showcase data (41 fictional accounts)
dotnet run --project src/DeepSprout.Web -- --seed-showcase

# 4. Run (checks SQL Server, Ollama and the audio service, then starts the app)
powershell -ExecutionPolicy Bypass -File tools/start-deepsprout.ps1
```

Open **https://localhost:7443/**. Partner workspaces live at `/workspaces/{area}/{page}`, and `?demo=1` opens a fictional local demo. Alternatively, open `DeepSprout.sln` in Visual Studio, set `DeepSprout.Web` as the startup project and press F5.

Showcase accounts and their scenarios are listed in [`docs/implementation/showcase-accounts.md`](docs/implementation/showcase-accounts.md). They use reserved `.test` domains, so no email is ever sent. More detail: [authentication guide](docs/backend/authentication/README.md) · [EF Core adoption](docs/architecture/database/efcore-v5-adoption.md) · [showcase environment](docs/implementation/showcase-environment-2026-12-20.md).

## 🧪 Testing and quality

```powershell
dotnet build DeepSprout.sln
node --use-system-ca --test tests/workspace-clean-urls.test.mjs
node --use-system-ca --test tests/workspace-dashboards.test.mjs
node --use-system-ca --test tests/billing-integration.test.mjs   # real Stripe Sandbox
```

- **Integration suites** restore a **disposable SQL Server database** from a backup and start their own host, so tests never touch development data.
- **Browser flows** run with Playwright and Chromium.
- **On every pull request**, [GitHub Actions](.github/workflows/graduation-demo-sql-smoke.yml) migrates a fresh database, starts the app and signs in 24 seeded accounts.
- **Database checks:** [`DeepSprout-v5-NEGATIVE-TESTS.sql`](docs/architecture/database/v5-lean-design/submission/) runs rolled-back constraint tests.

Known limitations are listed honestly in Chapter 5 of the [graduation documentation](docs/graduation/DeepSprout_Graduation_Documentation.pdf). For example, the JoPACC sandbox never settles payments, and the Shield extension is installed locally.

## 📅 Project timeline

<p align="center"><img src="docs/graduation/diagrams/fig-gantt.png" alt="Gantt chart of nine sprints from September to December 2026" width="100%"></p>

## 📁 Repository structure

```text
.
├── DeepSprout.sln                  # open in Visual Studio
├── src/
│   ├── DeepSprout.Web/             # MVC app: Controllers, Services, Views, wwwroot, Program.cs
│   ├── DeepSprout.Domain/          # entities
│   ├── DeepSprout.Application/     # contracts and DTOs
│   └── DeepSprout.Infrastructure/  # V5 EF Core context and migrations
├── tests/                          # Node + Playwright suites, C# verification projects
├── extensions/digital-shield/      # optional Chrome extension
├── docs/
│   ├── DeepSprout.md               # product specification
│   ├── graduation/                 # documentation (PDF/DOCX), UML diagrams, screenshots
│   ├── architecture/database/      # v5-lean design, data dictionary, ERDs
│   └── implementation/             # verification records and decisions
├── tools/                          # start-deepsprout.ps1, Azm benchmarks, showcase verifiers, diagram helpers
└── DESIGN.md · AGENTS.md
```

## 🛣️ Status and roadmap

Version **1.0** (December 2026) runs locally with every personal and partner workflow on SQL Server.

Next steps:

- ☁️ Azure App Service + Azure SQL with CI/CD
- 🌍 Full Arabic (RTL) interface
- 🧩 Digital Shield in the Chrome Web Store with consent-aware sync
- 📱 PWA, then a native app
- 💳 Real CliQ payments for Institutions
- 🔬 A research partnership to validate the effect on focus

The [current product guide](docs/current-product-guide.md) records every page and cycle in detail.

## 🎓 Graduation project

DeepSprout is a graduation project of the **[Orange Coding Academy](https://orange.jo/en/corporate/csr/coding-academy)** (Orange Jordan × Simplon), designed and built by **Ahmad Bani-Hamad**.

| Deliverable | Link |
| --- | --- |
| Project documentation, 47 pages with UML, test cases and screenshots | [PDF](docs/graduation/DeepSprout_Graduation_Documentation.pdf) · [DOCX](docs/graduation/DeepSprout_Graduation_Documentation.docx) |
| Diagrams (PNG + SVG sources) | [`docs/graduation/diagrams`](docs/graduation/diagrams) |
| Application screenshots | [`docs/graduation/screenshots`](docs/graduation/screenshots) |
| Product specification | [`docs/DeepSprout.md`](docs/DeepSprout.md) |

## 🤝 Contributing and license

Start with [`docs/DeepSprout.md`](docs/DeepSprout.md), then [`AGENTS.md`](AGENTS.md), [`DESIGN.md`](DESIGN.md) and the [documentation map](docs/README.md). Keep changes scoped, add evidence for any cross-workspace effect, and preserve Azm’s approved artwork. Open an issue or pull request with the affected route, the expected behaviour and the test result.

There is no repository-level `LICENSE` file. The root `package.json` has an `ISC` metadata field, but that alone is not a verified license for all source and artwork. Ask the repository owner before reusing or redistributing assets outside the project.

<div align="center"><sub>Made with 🌱 in Jordan · <i>Less scrolling. More living.</i></sub></div>
