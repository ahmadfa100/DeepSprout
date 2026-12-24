# Supervisor and Institution dashboards, 22 December 2026

Live dashboards for the Supervisor workspace (Overview, Attendance trends, Group progress) and the Institution Representative workspace (Overview, Initiative portfolio, Admissions, Attendance trends), and the fix for the Supervisor sidebar that disappeared on Outdoor activities. No schema change (still 63 tables).

## Code

| Part | Files |
|---|---|
| Read API `api/workspace-dashboard` | `Controllers/WorkspaceDashboardController.cs` (Supervisor), `.Institution.cs` (Representative), `.Attendance.cs` (weekly attendance) |
| Dashboards | `wwwroot/src/workspaces/pages/dashboard-live.js`, `dashboards.css` (registered in `workspace-styles.css`) |
| Wiring | `pages/staff-live.js` (Supervisor), `pages/initiative-live.js` (Institution), `pages/institution-live.js` (direct links keep their query) |
| Coach (added later the same day) | `Controllers/WorkspaceDashboardController.Coach.cs`; Coach dashboard, My groups and group roster in `dashboard-live.js`; Coach menu (`COACH_MENU`) in `staff-live.js` |
| Test | `tests/workspace-dashboards.test.mjs`, `tests/coach-dashboard.test.mjs` |

The old promotional Institution landing (`rep-dashboard.js`) now serves only the local demo.

## Access

Every endpoint repeats the rule of the page it links to: Supervisor dashboard = active Initiative Supervisor appointment (`InitiativeStaffAccess.Active`, as `api/initiative-staff/scope`); Supervisor attendance = `AttendanceQrService.Supervisors` (as the Attendance page); Representative = `InstitutionAccess.VerifiedInstitutions`; Coach = active Coach appointment, limited to the Coach's own groups (`InitiativeStaffAccess.CoachGroups`, as `api/initiative-work/coach`). An Initiative filter outside the Institution returns 404, like a missing record.

## Metric definitions

| Metric | Source |
|---|---|
| Accepted students | Applications `Accepted` of active people |
| Students placed / unassigned | Active placements of accepted students (`InitiativeGroupRecords.CurrentStudents`); unassigned = accepted − placed |
| Groups / active coaches | Non-archived groups; coaches with an active Coach appointment assigned to one |
| Seats used | Accepted + Suspended + live seat offers (`InitiativeSeats.Used`); capacity = current revision capacity (max 135) |
| Active applications | Pending, Queued (waiting list), Offered, Accepted, Suspended — one status each, no overlap |
| Excuses to recommend / to decide | `Submitted` (Supervisor) / `Recommended` (Representative) excuses on recorded absences, as in `InitiativeExcusesController` |
| Coach reports to review | Submitted Coach reports in the Initiative's groups with no review |
| Attendance to record | Completed sessions on the Supervisor's own duty with confirmed registrations and no recorded outcome |
| Session needs a supervisor | Upcoming published session that requires attendance and has no active duty |

**Weekly attendance.** Calendar weeks Monday–Sunday in Asia/Amman; only weeks that have ended (4, 8, 12 or all completed weeks). Eligible registration = a confirmed registration (or one with a recorded outcome) of a session that requires attendance, is not cancelled and has ended. Outcomes are exclusive: present, late, absent, not recorded. Rate = (present + late) ÷ eligible, counts summed before dividing. Accepted excuses stay recorded absences and are shown as "excused". A week without eligible sessions has no rate.

## Deviations from the design references

- No preview role switch, sample numbers or demo reset; the shell's workspace switcher and account controls stay.
- Extra attention items where the workflow exists: applications a Supervisor may approve, attendance still to record, groups without a coach, free seats with people waiting.
- "View history" links are omitted (there is no page listing these events); each activity item links to its own page. The activity list is built from record timestamps (reports, excuse decisions, recorded attendance, publications, appointments), not the full audit log.
- Group names link to group management: Supervisors have no per-group page.
- Trends exclude the current, unfinished week.

## Coach workspace

Dashboard tabs: Overview (to review, physical work to receive, overdue work, report drafts; upcoming deadlines; schedule; recent activity) and Student progress (assignment progress bars and a per-student table for each group). My groups lists each group with student, review and overdue counts; a group page shows its roster with each student's work.

| Coach metric | Source |
|---|---|
| Students | Current students (`InitiativeGroupRecords.CurrentStudents`) placed in the Coach's own groups |
| To review | Submitted, not awaiting physical receipt, on a published assignment (same as the Review queue and Coach reports `PendingReview`) |
| Overdue work | Published, past due, still Assigned, In progress or Needs revision (Coach reports `IsOverdue`) |
| Open assignments | Published assignments with no due date or a due date still ahead |
| Report drafts | The Coach's own Draft Coach reports for these groups |

The Coach sidebar is fixed (`COACH_MENU`): Dashboard · Teaching (My groups, Assignments, Reviews, Schedule) · Insight (Reports, Group Garden) · Account (Staff appointments, Notifications). Previously the section labels were filtered out, Schedule and Group Garden were appended at the end, and Staff appointments was missing. Schedule rows never show "Needs supervisor" to a Coach. Coaches get no attendance trends: they have no attendance access.
