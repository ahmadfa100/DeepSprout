# Showcase initiative verification, 21 December 2026

Checked `DeepSprout_Development` directly (read-only SQL), the institution APIs, and the rendered pages in Chrome as both Institution Representatives (Rania Al-Tamimi for Nebras, Samer Al-Khasawneh for Green Horizons). No data was reset, deleted, duplicated or hardcoded, and no authorization rule was changed.

## Verification matrix

Counts are database / rendered UI. "—" means the page does not exist for that role or the count is not shown to a Representative.

| Initiative (institution) | Status | Students | Groups | Sessions | Staff (active) | Assignments (DB) | Attendance records (DB) | UI matches DB |
|---|---|---|---|---|---|---|---|---|
| Web Development Foundations, Spring 2026 (Nebras) | Completed | 8 Completed / 8 | 1 (Archived) / 1, 8 students | 13 / 13 | 2 (1 Supervisor, 1 Coach) / 2 | 3 (Closed) | 104 (94 Present, 2 Late, 8 Absent) | Yes, after fix 2 |
| Data Analytics with Python, Summer 2026 (Nebras) | Completed | 6 Completed / 6 | 1 (Archived) / 1, 6 students | 13 / 13 | 2 / 2 | 3 (Closed) | 78 (73 / 2 / 3) | Yes, after fix 2 |
| Full-Stack Software Development, Winter 2026 (Nebras) | Published, running | 10 Accepted, 1 Rejected / 10, 1 closed | 1 / 1, 10 students | 30 / 30 | 2 / 2 | 6 (Published) | 180 (145 / 11 / 24) | Yes |
| Applied AI Professional Program 2026-27 (Nebras) | Published, running | 10 Accepted, 1 Queued, 1 Withdrawn / 10, 1, 1 | 1 / 1, 10 students | 29 / 29 | 2 / 2 | 7 (Published) | 170 (143 / 12 / 15) | Yes |
| UI/UX Design Fundamentals, Spring 2027 (Nebras) | Published, upcoming (starts 2027-03-07) | 3 Pending | 0 | 0 | 0 | 0 | 0 | Yes: genuinely empty, see below |
| Environmental Field Leadership, Winter 2026/27 (Green Horizons) | Published, running | 10 Accepted / 10 | 1 / 1, 10 students | 8 / 8 | 2 / 2 | 4 (Published) | 40 (35 / 2 / 3) | Yes |

Sessions with no initiative (outdoor camp sessions, `InitiativeId` NULL): 8 rows, 32 attendance records, shown under Outdoor Activities and Bookings (Green Horizons: 12 / 12 confirmed places on the published activity, 2 waiting).

Totals across both institutions: 6 initiatives, 5 groups, 10 initiative staff appointments (plus the two Representatives), 101 initiative-linked sessions plus 8 camp sessions, 604 attendance records for initiatives plus 32 for camps. The report's headline numbers (5 groups, 30 students) were correct: the data was never missing.

## Why several pages looked empty

The data was present. The pages were showing **UI/UX Design Fundamentals, Spring 2027**, the only initiative with nothing in it (3 pending applications, no sessions, groups or staff, because it is an upcoming initiative).

### Root cause 1: wrong default initiative (confirmed in the browser)

- `GET /api/initiatives/owned` returns newest first (`Id` descending), so UI/UX was first.
- Every institution page picked the first item whose status was `Published`. Upcoming initiatives are also `Published`, so UI/UX won over the two running ones. Attendance and Group Garden did not even check the status; they took the first item.
- Reproduced: Applications & Students opened on UI/UX with no `?initiative=`.

### Root cause 2: the selection was lost between pages

- The sidebar links carry only `?institution=`. Each page re-ran its own default, so choosing Full-Stack on Sessions and clicking Applications jumped back to the default.

### Root cause 3: completed initiatives lost their roster on the Groups page

- `InitiativeGroupsController.Manage` listed only applications with status `Accepted`. Completed students have status `Completed`, and their placements are ended with reason `Completed`, so the page showed 0 students, 0 coaches and "No active students here".
- The coach came only from appointments of still-eligible initiatives, so a completed initiative showed no coach.
- Applications & Students also showed "Accepted students 0 / 20" for a cohort of 8 who completed.

## Fixes

| File | Change |
|---|---|
| `wwwroot/src/workspaces/pages/institution/initiative-choice.js` (new) | One shared rule: URL choice, then the remembered choice for this Institution (per browser tab, `sessionStorage`), then running, then upcoming, then the most recent. Running = Published or RegistrationClosed and inside its start and end dates. |
| `wwwroot/src/workspaces/pages/initiative-live.js` | Applications, Sessions, Attendance and Excuses, Group Garden, Reports and Team & Groups all use the shared rule. The "unavailable to your Institution" error for an unknown `?initiative=` is unchanged. |
| `Controllers/InitiativeGroupsController.cs` (`Manage`, read-only) | Includes `Completed` students, shows them in the group they completed in, counts those placements, names the group's Coach from the group record, and returns a `completed` flag. `canManage` is unchanged, so completed initiatives stay read-only; no write endpoint was touched. |
| `.../institution/groups-live.js` | Completed initiatives show "Students who completed" and "Coaches", and no "needs a group" prompt. |
| `.../institution/participants-live.js` | Completed initiatives show "Students who completed 8 / 20". |
| `wwwroot/src/workspaces/pages/staff-live.js` | The "Revoke" button is no longer offered on a completed initiative's staff (the server already refuses changes there). |

## Browser verification (Chrome, real sign-ins)

- With no remembered choice, Applications, Sessions and Groups open on **Applied AI** (running), not UI/UX.
- Picking Full-Stack on Sessions, then clicking Applications, Team, Attendance, Reports and Sessions in the sidebar kept Full-Stack on all five. Group Garden and Groups, opened by URL without an initiative, also kept it.
- Web Development Foundations, Groups: 8 students who completed, 1 group "Spring 2026 Cohort" (8 / 12, Archived), Coach Omar Al-Khalil, History available. Data Analytics: 6 students, Coach Lina Al-Masri.
- Applications for both completed cohorts show their students under Closed & history and the "Students who completed" figure.
- Completed Staff page: 0 Revoke buttons, 2 Details buttons. Attendance and Sessions for completed initiatives show their full history (13 sessions each).
- Green Horizons: its single initiative is the default on every page; Outdoor Activities, Bookings and Dashboard render consistent numbers.

Screenshot of the fixed page: `C:\Users\user\AppData\Local\Temp\claude-chrome-screenshots-uqR0fQ\screenshot-1797878408378-0.jpg`

## Notes and limits

- Representatives have no assignments page; assignment counts above come from the database (`task.Assignment` through the initiative's groups). Assignments of completed initiatives are `Closed`, not deleted.
- UI/UX Spring 2027 has no sessions, groups or staff in the seed. That is correct for an upcoming initiative, and I did not add records.
- The selection memory is per browser tab. A new tab starts again from the running initiative.
- Supervisor, Coach and Student workspaces have their own selectors; they were not part of this change.
- The server on `:7443` (the one started from `bin/`) returns 404 for every page, including `/login`, so I used the other development servers. I did not touch or restart it. It needs a rebuild to pick up the Manage endpoint change; the JavaScript changes load without a rebuild.
- The automated test suites were not run. Verification was in the real browser against the development database.
