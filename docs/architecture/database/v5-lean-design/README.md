# DeepSprout v5 lean design: the approved 63-table database

**Status: approved by the product owner; current revision v5-lean-5 (22 December 2026).** 63 application tables, 19 schemas, 156 foreign keys (see `validation-report.txt`), no triggers, no stored procedures. This folder is the single source of the target schema. The index of all database documents is [`../README.md`](../README.md).

## Revisions

| Revision | Date | Change |
|---|---|---|
| v5-lean-1 | 5 November 2026 | 58 tables (the 57-table draft plus `activity.PracticeVersion`). Built by hand into `DeepSprout_V5_Demo` |
| v5-lean-2 | 8 November 2026 | Onboarding 2.0 and the 4 November v4.1 decisions, inside the same 58 tables: `IndividualProfile.JourneyLevel` (default 1, ≥ 1), versioned setup answers stored as one JSON object, stages `QuickSetup`/`Story`/`Home`, accepted plans must carry their acceptance time, Institution-only organizations with Institution-owned outdoor activities (`provider.Experience.OrganizationId`), invitation-only staff appointments (no `Requested`), and read-only retired tables `coach.CoachProgram` and `partnership.PartnershipLink`. Demo data gains a new Individual at Home with an unactivated Week 1 plan; the Provider demo organization is now an Institution |
| v5-lean-3 | 4 December 2026 | Phase 9, owner-approved: adds exactly three tables in the new `billing` schema (`Subscription`, `Payment`, `WebhookEvent`) for Stripe Sandbox subscriptions; 58 + 3 = 61. No earlier table changes. They have no v4 ancestor (`base: null` with an `approved` note in `model.mjs`). No demo rows |
| v5-lean-4 | 21 December 2026 | Owner-approved: adds exactly one table, `ops.PushSubscription`, for Azm Web Push (one row per browser and device, unique endpoint, consistent revocation); 61 + 1 = 62. No earlier table changes. Migration `20261221072248_V5Lean4PushSubscription`. Negative tests T52–T57. No demo rows |
| v5-lean-5 | 22 December 2026 | Owner-approved: `billing.Subscription` gains `PlanCode` (PersonalPlus / OrganizationGrowth), `OrganizationId` and `Provider` (Stripe / JoPACC), Stripe columns become nullable, JOD is allowed, and the live-subscription unique index is split per person and per organization; `billing.Payment` gains `Provider`, `IdempotencyKey`, JoPACC message/instruction/confirmation ids, `ProviderResult`, `ExpiresAtUtc`, `LastCheckedAtUtc` and the states Pending/Cancelled/Expired (one Pending attempt per subscription); adds exactly one table, `billing.UsageCounter`; 62 + 1 = 63. Existing rows become PersonalPlus/Stripe through defaults. Migration `20261222085854_V5Lean5BillingEntitlements`. Negative tests T58–T69. No demo rows |

The rationale documents 05–08 and `submission/AUDIT-RESPONSE.md` were written for the 57-table draft before v4.1. Their reasoning about merged tables, JSON columns and service-level rules still applies; their table count, independent Coach/Provider ownership and Supervisor self-request statements are superseded by this README and the [persistence contract](../persistence-contract.md).

## Files

| File | Content | Kind |
|---|---|---|
| [01-table-inventory.md](01-table-inventory.md) | All 63 tables: purpose, feature, keys, main columns | generated |
| [02-data-dictionary.md](02-data-dictionary.md) | Every column, type, nullability, default, JSON shape, status values, constraints | generated |
| [03-v4-to-v5-mapping.md](03-v4-to-v5-mapping.md) · [csv](v4-to-v5-mapping.csv) | How each table of the earlier 87-table set maps into v5, plus the three owner-approved additions | generated |
| [04-erd.md](04-erd.md) | Mermaid ERDs per schema | generated |
| [appendix-table-width.md](appendix-table-width.md), [legacy-checks-disposition.csv](legacy-checks-disposition.csv), [schema.json](schema.json), [validation-report.txt](validation-report.txt) | Widths, legacy check dispositions, machine-readable model, generator report | generated |
| [05](05-simplification-decisions.md)–[08](08-final-recommendation.md) | Design rationale (57-table draft) | hand-written, historical rationale |
| [submission/](submission/README-SUBMISSION.md) | Executable script, negative tests, adoption script, upgrade script, validation results | generated + hand-written |

## Regenerating

`generator/model.mjs` is the source of truth. It derives each table from the frozen earlier table set in `generator/base/v4-schema.json` (read-only input) plus explicit changes. From `generator/`:

```sh
node build.mjs        # schema.json and documents 01-04, CSVs, appendix, validation report
node emit-sql.mjs     # submission/DeepSprout-v5-FULL-Database.sql (schema + DEMO data + queries)
node emit-efcore.mjs  # EF Core entities and configuration under src/
```

The build fails if a base table has no disposition or a foreign key points nowhere. Do not hand-edit generated files. After a schema change, add a migration for `DeepSproutV5DbContext` (see [EF Core adoption](../efcore-v5-adoption.md)) and run the negative tests on a fresh database.

## Reading the ERDs

Mermaid renders in GitHub, VS Code (Markdown preview with a Mermaid extension) and most documentation tools. Each schema diagram shows keys, foreign keys and status columns; full columns are in the data dictionary.
