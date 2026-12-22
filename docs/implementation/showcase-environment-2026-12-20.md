# Showcase environment, 20 December 2026

Development-only data for end-to-end testing and product demonstrations in `DeepSprout_Development`. Everything is created through the real Identity, schema and workflow rules. The Garden, Insights and dashboards are derived from seeded records, not stored states.

## Run and repeat

```
python tools/showcase/generate_assets.py                              # only if tools/showcase/assets is missing
dotnet run --project src/DeepSprout.Web -- --seed-showcase            # create once; later runs only refresh the logins
dotnet run --project src/DeepSprout.Web -- --seed-showcase --reset    # verified backup, remove every account except the administrator, recreate
node --use-system-ca tools/showcase/verify.mjs                       # sign in as every account and check role views and isolation (app on :7461)
```

Guards: Development environment only, database name must equal `ShowcaseSeed:Database` (default `DeepSprout_Development`), no pending migrations. A plain run is idempotent: it reports `existing` and creates nothing. `--reset` takes a checksummed copy-only backup and runs `RESTORE VERIFYONLY` before it deletes anything. Dates are written for the week of 20 December 2026 and move by whole weeks on later runs, so weekdays and the past/upcoming split stay correct. `tools/showcase/verify-writes.mjs` changes data and must only run on a disposable copy.

The old `GraduationDemoSeed` recreated 24 "(Demo)" accounts on every Development start; it is now disabled in `appsettings.Development.json` (`GraduationDemo:Enabled = false`).

## Database changes

Migration `20261220091458_V5AssignmentAssessment`, generated from `generator/model.mjs` (no new tables; 61 tables, 814 columns):

| Column / constraint | Purpose |
|---|---|
| `task.Assignment.AssessmentJson` | Learning objectives, deliverables, rubric criteria with points, maximum grade, Coach resource files |
| `task.ReviewDecision.Score` `decimal(6,2)` | Numeric grade |
| `task.ReviewDecision.RubricScoresJson` | Points and comment per rubric criterion |
| `CK_SecureFile_Purpose` | Adds `AssignmentResource` |

`Down` refuses while grades, rubrics or resource files exist. Negative tests on fresh disposable databases: the same nine failures (T27–T39, lean-2 checks and role denials that the EF migration path has never created) before and after this migration, so no regression.

## Features added

- **Assignment assessment:** Coaches set objectives, deliverables, a maximum grade and a rubric whose points must equal the maximum. Reviews require a grade for Approved/Rejected on graded tasks; rubric points must be within each criterion and add up to the grade. Students see the brief, rubric, grade and per-criterion comments.
- **Coach resource files:** upload (up to 5), remove and authorized download for recipients, the group's Coach and Initiative Supervisors.
- **Submission formats:** PDF, DOCX, PPTX, ZIP, MP4/WebM, PNG/JPEG, TXT and source code. Each is checked by content (magic bytes, OOXML parts, macro and ActiveX rejection, ZIP expansion limit 200 MB, blocked executables inside archives, UTF-8 for code). Documents up to 5 MB; video, ZIP and slides up to 25 MB. Code is stored and served as `text/plain`; downloads use `nosniff` and a sandbox CSP.
- **Absence excuse documents:** optional PDF/PNG/JPEG with the excuse; downloadable by the student, the Initiative's Supervisors and the Representative.
- **Schedule conflicts:** a person cannot host, be on attendance duty for, register for, or hold a confirmed outdoor booking for two overlapping live sessions. Checked on session save and publication, outdoor team changes, session registration and outdoor booking.
- **Email safety:** reserved test domains (`.test`, `.example`, `.invalid`, `.localhost`) never receive mail, whatever SMTP is configured.

## Business rules assessed

| Rule | Where | Assessment |
|---|---|---|
| A student can be Accepted in only one Initiative at a time | filtered unique index on `InitiativeApplication(PersonId)` | Too strict for real training centres (for example a bootcamp plus a short workshop). Applications to another Initiative can be submitted but cannot be approved until the first ends. Proposal: owner decision to scope it per Institution or allow a small number of concurrent seats, enforced in the approval command together with the new overlap check. Not changed. |
| At most three active Supervisors per Initiative; one active appointment per role per Initiative | `InitiativeStaffController` | Reasonable. There is no cross-Initiative limit: Khaled Al-Momani supervises Initiatives A and B. |
| Coaches can only be appointed to Initiatives | `CK_StaffAppointment` | Outdoor Activities have Supervisors only, so the Green Horizons trainer coaches an Initiative whose Outdoor Activity component is the Dibeen camp, as the product design intends. |
| Birdhouse rewards for camp completion | Camp decisions record `birdhousePolicy = PendingApproval` | Documented owner gate (persistence contract, Phase 5D). Seeded completions follow it, so no birdhouses appear. An owner decision would enable them for existing records without reseeding. |
| Overlapping sessions | previously unchecked | Added (see above). |

## Data created

| Entity | Count | Entity | Count |
|---|---:|---|---:|
| Accounts (with administrator) | 42 | Assignments / recipients | 23 / 203 |
| Institutions | 2 | Submission attempts | 165 |
| Initiatives (3 current, 2 completed, 1 upcoming) | 6 | Reviews (graded) | 149 (114) |
| Outdoor Activities (1 completed camp, 1 upcoming) | 2 | Files on disk | 279 |
| Staff appointments / groups | 12 / 5 | Practice attempts | 1,310 |
| Applications | 50 | Routine check-ins | 2,798 |
| Sessions / registrations | 101 / 852 | Recovery cycles / scheduled actions | 151 / 6,327 |
| Attendance (Present 518, Late 31, Absent 55) | 604 | Weekly reviews | 386 |
| Excuses (Submitted 4, Recommended 2, Accepted 5, Rejected 3) | 14 | Notifications / audit events | 531 / 4,394 |
| Bookings / completions / reports | 24 / 22 / 11 | Community posts / comments | 9 / 14 |

Not supported by the product and therefore not seeded: personal biographies, skills and profile photos; announcements; badges, XP and points (rewards are the Garden and practice levels; certificates are Completion records with certificate numbers).

## Verification

- All FK and CHECK constraints re-validated `WITH CHECK`; none untrusted. No audit rows or notifications for missing people; every attachment and resource reference resolves; every `SecureFile` exists on disk at its recorded size; no grade above its maximum; no queued email.
- `verify.mjs`: 41 of 41 showcase logins and all role and isolation checks pass (Coach, Supervisor and Representative scopes, cross-Institution denials, student file isolation). The administrator signs in with their own credentials, which the script does not use.
- `verify-writes.mjs` on a disposable copy: every upload, rejection, grading, excuse-document and schedule-conflict check passes.
- Browser: student Garden, task brief/rubric/grade view, Coach review queue and rubric dialog, Institution bookings.

## Purge

1,041 rows removed from 48 accounts and 10 organizations. The administrator keeps their login, Google link, consent, personal plan and practice, community post and Stripe Sandbox subscription. Ten files of removed records were moved to `src/DeepSprout.Web/obj/purged-files/`. Backups: `DeepSprout_Development_pre_showcase_20261220.bak` and `DeepSprout_Development_pre_showcase_reset_20261220_095757.bak` in the SQL Server backup folder.
