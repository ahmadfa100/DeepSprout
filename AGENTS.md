# DeepSprout agent guidance

Read `DESIGN.md` and its linked `docs/DeepSprout-DESIGN.md` before UI work. Treat proposed numeric tokens and fonts as provisional; inspect the existing styles, components, assets, and rendered page before adopting them. Preserve DeepSprout's ivory/sage identity and original Azm assets. The intended Garden direction is one clean white/ivory scene with one main plant; change the current Garden only in a separately scoped task.

Use project-local `.agents/skills/` instructions when relevant: `image-to-code` for an image-led public page, `design-taste-frontend` for public-facing pages, `high-end-visual-design` for selective craft, `redesign-existing-projects` for a focused redesign, and `web-design-guidelines` for UI review. Product constraints and the established identity take precedence over generic style suggestions. Keep design-only tasks clear of routes, behavior, APIs, database, and backend logic. Check the actual framework before using framework-specific guidance; this checkout is a single ASP.NET Core MVC solution (`DeepSprout.sln`): Razor views in `src/DeepSprout.Web/Views`, runtime assets in `src/DeepSprout.Web/wwwroot`.

## Backend coding standard

Backend code should be at a beginner-to-intermediate Orange Coding Academy ASP.NET Core MVC student level: straightforward C#, clear Controllers, small DTOs, EF Core, LINQ, understandable methods, and minimal necessary abstractions. The code must remain easy to explain, debug, and defend during graduation evaluation without compromising security or correctness.

Use the existing MVC structure. Avoid CQRS, MediatR, generic repositories and event buses. The [backend implementation plan](docs/implementation/backend-start-plan.md) lists open delivery stages.

## Architecture and data rules

- Authority: owner decisions (`docs/architecture/p0-target-v4.1.md` and its 8 November and 1 December addenda), then the approved database (`docs/architecture/database/README.md`), then `docs/DeepSprout.md` v4.1, then implemented workflows. Dated reports and screenshots are evidence, not requirements. `docs/README.md` maps each question to its one current document.
- The approved database has **63 application tables** (v5 lean design, revision v5-lean-5: the 58-table v5-lean-2 design, the three owner-approved Phase 9 billing tables `billing.Subscription`, `billing.Payment`, `billing.WebhookEvent`, the owner-approved Azm Web Push table `ops.PushSubscription` from 21 December 2026, and the owner-approved `billing.UsageCounter` from 22 December 2026, when `billing.Subscription`/`billing.Payment` also gained organization-plan and JoPACC columns). Subscription limits are switched by `Subscriptions:EnforcementEnabled` (default false); see `docs/implementation/subscriptions-and-entitlements.md`. Do not add a business table without explicit owner approval, and never return to the 129-table M1 model. Change the schema only in `docs/architecture/database/v5-lean-design/generator/model.mjs`, then run `build.mjs`, `emit-sql.mjs` and `emit-efcore.mjs`, add a migration for `DeepSproutV5DbContext`, and run the negative tests on a fresh disposable database.
- Never hand-edit generated files: `*.g.cs` under `src/*/V5/`, `schema.json`, documents 01–04 and the full SQL script in `v5-lean-design/`.
- `DeepSproutDbContext`, `src/DeepSprout.Infrastructure/Migrations`, the M1 domain entities and `tests/DeepSprout.DatabaseValidation` belong to the historical `DeepSprout_Validation` database. Do not extend them, do not delete applied migrations, and do not run the validation harness against any other database.
- SQL-backed slices include Individual authentication, Quick Setup, Recovery, practice, Offline Routine, Insights, Personal Garden and Community moderation. Use `docs/architecture/database/persistence-contract.md` for ownership and evidence boundaries. Partner demos and local Shield data remain separate.
- Retired by v4.1: the Outdoor Provider workspace, independent Coach Programs, Supervisor self-request and cross-owner partnerships. Retired by Onboarding 2.0: mandatory baseline assessments, Journey Level 0, assessment-gated plan activation and automatic weekly Lab windows. Do not reintroduce them.
- Final owner decision (1 December 2026): the four personal Lab assessments are retired. Preserve `lab.InstrumentVersion`, `lab.AssessmentAttempt`, their mappings, all existing rows and private relationships. The active product accepts no Lab reads or writes. Onboarding has exactly six Quick Setup questions before HeroReels and Home at Journey Level 1.
- Do not apply migrations to `DeepSprout_V5_Demo` or `DeepSprout_Validation` without the owner's go-ahead and a verified backup. Test on databases you create and drop yourself.
- HeroReels, Azm and the onboarding, Home and Garden visuals are protected; data or cleanup tasks must not change them.

<!-- CODEGRAPH_START -->
## CodeGraph

In repositories indexed by CodeGraph (a `.codegraph/` directory exists at the repo root), reach for it BEFORE grep/find or reading files when you need to understand or locate code:

- **MCP tool** (when available): `codegraph_explore` answers most code questions in one call — the relevant symbols' verbatim source plus the call paths between them, including dynamic-dispatch hops grep can't follow. Name a file or symbol in the query to read its current line-numbered source. If it's listed but deferred, load it by name via tool search.
- **Shell** (always works): `codegraph explore "<symbol names or question>"` prints the same output.

If there is no `.codegraph/` directory, skip CodeGraph entirely — indexing is the user's decision.
<!-- CODEGRAPH_END -->
