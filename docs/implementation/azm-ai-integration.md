# Azm — local AI guide (updated 21 December 2026)

Azm is DeepSprout's AI guide. It runs entirely on this computer: Ollama for language and embeddings, and a small
Python service for speech. SQL Server and the existing C# rules stay the only source of data and decisions.
The model never writes to the database. It reads through tools and prepares changes as cards. The person confirms
each change, and the existing endpoints then carry it out and report the result. A card never claims success that
the endpoint did not report.

This version (21 December 2026) completes the first implementation:

- an action-first interface,
- the missing personal, institutional and Admin actions,
- Web Push on the owner-approved 62nd table,
- practice drafts for all four families,
- voice selection,
- one-command startup,
- end-to-end verification on a disposable database.

## 1. Architecture

```
Browser (member pages + partner workspaces)
  src/shared/azm/azm.js + azm.css     header presence, panel, voice, trusted cards, push settings
  azm-push-sw.js                      service worker: shows a push, opens the authorized link (no caching)
        │  /api/azm/*  (cookie auth + antiforgery, rate limit "azm")
        ▼
AzmController ── AzmAgent ── OllamaClient ──► Ollama 127.0.0.1:11434 (qwen3.5:4b, qwen3-embedding:0.6b)
     │              │
     │              └── AzmTools (catalog per workspace; reads through existing queries and API actions)
     ├── /context ──── AzmTools.Context (next step + suggestions, plain queries, no model)
     ├── AzmAudioClient ──► tools/azm-audio/azm_audio.py 127.0.0.1:8765 (Faster Whisper + Piper)
     └── AzmPreferences (IndividualProfile.PreferencesJson → "azm")
AzmPushController ── ops.PushSubscription (one row per browser/device)
AzmReminderWorker ──► ops.Notification (deterministic event ids, no model)
AzmPushWorker ──► reads ops.Notification, delivers to devices through the browser push services (VAPID, RFC 8291)
AzmContentController (Admin) ──► governance.ContentRelease Draft rows (practice drafts for human review)
```

| File | Responsibility |
|---|---|
| `Services/AzmSettings.cs` | `Azm` configuration (refuses non-loopback AI/audio addresses), VAPID settings |
| `Services/OllamaClient.cs` | The only class that knows Ollama |
| `Services/AzmAgent.cs` | System prompt, tool loop (≤ 3 rounds × 3 calls), safety and honesty guards, card ordering |
| `Services/AzmTools*.cs` | Tool catalog: `Personal`, `Actions`, `Explore`, `Workspace`, `Staff`, `Context` |
| `Services/AzmVisualScenes.cs` | Visual Observation scenes from DeepSprout's designed shape tokens, answers computed from the grid |
| `Services/AzmPreferences.cs` | Automations, memory, notification settings and voice inside `PreferencesJson` |
| `Services/AzmReminderWorker.cs` | Reminders, weekly summaries, new-opportunity alerts, "Weekly Review is open" |
| `Services/AzmPush.cs`, `AzmPushWorker.cs` | Web Push sending, endpoint allow-list, lock-screen text, delivery claims, retries, expiry |
| `Controllers/AzmController.cs` | `/api/azm/status, context, chat, transcribe, speak, voice, automations, settings, memory` |
| `Controllers/AzmPushController.cs` | `/api/azm/push/key, devices, check, subscriptions, unsubscribe, test, open` |
| `Controllers/AzmContentController.cs` | `/api/azm/practice-drafts` (create, read, edit, review, audio) — Platform Admin |
| `wwwroot/src/shared/azm/` | The Living Trail UI (`azm.js`, `azm.css`; `azm-stage.js` = call visuals, loaded on demand) |
| `Services/AzmEmail.cs` | Azm notices by email: outbox queueing, composition, `AzmEmailWorker` (SMTP via `VerificationEmail`) |
| `wwwroot/azm-push-sw.js` | Push service worker |
| `tools/azm-audio/azm_audio.py` | Faster Whisper + Piper over loopback HTTP (installed-voice allow-list) |
| `tools/azm-bench/` | Benchmarks and acceptance suites (see section 10) |
| `scripts/start-deepsprout.ps1` | One-command local startup (section 2) |

No CQRS, repositories, event buses, vector database or second notification platform were added.

## 2. Starting everything (one command)

```powershell
powershell -ExecutionPolicy Bypass -File scripts\start-deepsprout.ps1
```

Options: `-Port 7443` (default, the launch-profile port), `-Database <name>` (use another database), `-NoAi`,
`-NoAudio`, `-Whisper small.en`. The script works in Windows PowerShell 5.1 and prints no secrets. It:

1. checks `dotnet`, that the HTTPS port is free (naming the process that holds it), that SQL Server and the database
   are reachable, and whether the database has the push migration. **It never migrates or changes a database**; it
   prints the backup and migration commands instead.
2. creates the shared audio key once as the user environment variable `AZM_AUDIO_KEY` (if missing).
3. creates Web Push VAPID keys once in this project's User Secrets (`Azm:PushPublicKey`, `Azm:PushPrivateKey`;
   outside the repository). It edits `secrets.json` with Node so other secrets keep their types.
4. starts Ollama if it is installed but not running, and checks that `qwen3.5:4b` is pulled.
5. starts the audio service hidden (logs in `%LOCALAPPDATA%\DeepSprout\logs`) and waits for it to be ready.
6. runs the web app in the window. **Ctrl+C stops it, and the script then stops the services it started.**

AI and audio are optional. If either cannot start, DeepSprout runs and Azm says it is offline (verified, section 9).

**The earlier "exit code 127".** The previous session's `run-web.sh` launcher failed five times with 127. Its captured
output shows the real cause: Kestrel could not bind port 7461 because an earlier test server still held it. The
unhandled .NET exception was reported by Git Bash as 127, which hid the cause. The script now checks the port first,
names the process holding it and suggests `-Port`, and it runs natively in PowerShell rather than Git Bash.

**Owner's development database.** `DeepSprout_Development` is still at `20261220091458_V5AssignmentAssessment` and has
no `ops.PushSubscription` table yet. It was **not** migrated. Push stays off there until you run:

```powershell
sqlcmd -S . -E -C -Q "BACKUP DATABASE [DeepSprout_Development] TO DISK = N'DeepSprout_Development-before-push.bak' WITH COPY_ONLY, INIT"
$env:DEEPSPROUT_V5_CONNECTION = 'Server=localhost;Database=DeepSprout_Development;Trusted_Connection=True;Encrypt=True;TrustServerCertificate=True'
dotnet ef database update --project src\DeepSprout.Infrastructure --startup-project src\DeepSprout.Infrastructure --context DeepSproutV5DbContext
```

Configuration (`appsettings.json`, section `Azm`): `Enabled`, `OllamaUrl`, `ChatModel` (`qwen3.5:4b`),
`EmbeddingModel`, `ChatTimeoutSeconds`, `ContextTokens`, `AudioUrl`, `AudioKey` (or env `AZM_AUDIO_KEY`),
`RemindersEnabled`, `ReminderIntervalSeconds` (30), `PushPublicKey`/`PushPrivateKey` (User Secrets only),
`PushSubject`, `PushIntervalSeconds` (10). Audio service: `AZM_WHISPER` (`base.en`), `AZM_VOICE`
(`en_US-lessac-medium`, default voice), `AZM_AUDIO_PORT`.

## 3. Database change (owner-approved): 61 → 62 tables

| | |
|---|---|
| Table | `ops.PushSubscription` (v5-lean-4) — one browser on one device where a person allowed push |
| Columns | `PublicId`, `PersonId → iam.Person`, `Endpoint` (unique, allow-listed push host), `P256dh`, `Auth`, `DeviceLabel` ("Chrome on Windows", never the full user agent), `LastNotificationId` (delivery watermark), `FailureCount`, `LastSuccessAtUtc`, `LastFailureAtUtc`, `RevokedAtUtc` + `RevokeReason` (`Unsubscribed`, `SignedOut`, `Expired`, `Failed`, `Replaced`) |
| Changed only through | `generator/model.mjs` → `build.mjs`, `emit-sql.mjs`, `emit-efcore.mjs` (re-running them reproduces every generated file byte for byte) |
| Migration | `20261221072248_V5Lean4PushSubscription` (no existing table, column or row changes) |
| Negative tests | T52–T57 added: positive control, duplicate endpoint, unknown person, revoked without reason, unknown reason, negative failure count |
| Verification | Fresh disposable database from the full script: **62 tables, 56 PASS / 0 FAIL / 1 INFO** ([evidence](azm-evidence/negative-tests-v5-lean-4.txt)), then dropped. The EF migration applied cleanly to the disposable `DeepSprout_AzmTest` (restored from the copy-only backup): 62 tables. |
| Docs updated | `AGENTS.md`, `database/README.md`, `v5-lean-design/README.md`, `submission/README-SUBMISSION.md`, `persistence-contract.md` |

Everything else Azm keeps stays in existing structures: `IndividualProfile.PreferencesJson` key `azm`
(automations, memory, notify, voice), `ops.Notification`, `governance.ContentRelease` (practice drafts),
`ops.AuditEvent`. No other table was added.

## 4. Tools and actions

Tools act only for the signed-in person (no person-id parameter), validate arguments in C#, and are offered **only in
their own workspace**. Personal tools appear on personal pages, Coach/Supervisor tools in the staff workspace,
Representative tools in the Institution workspace and Admin tools in the Admin workspace. A tool not offered is refused
even if the model names it. Card types: **action** (something to do or confirm) or **info** (records).

**Personal (Individual)**

| Tool | Result | Carried out by (existing logic) |
|---|---|---|
| `get_today`, `get_recovery_plan`, `get_activities`, `get_garden`, `get_insights`, `get_shield_status`, `get_my_registrations` | info cards from records (Today now has a real Start / Weekly Review button) | read-only |
| `weekly_review` *(new)* | **Weekly Review card**: the questions, the real current plan, an editable proposal (days stepper, minutes, practice) and the Roadmap's own preview | `POST /api/recovery-plan/weekly-review/preview` → `/weekly-review` |
| `reschedule_activity` *(new)* | explains that the plan does not move single dates; offers the Weekly Review card | — (unsupported, honest alternative) |
| `start_practice` *(new)* | Start card (today's plan practice first, else an eligible practice at the person's level) | the practice screen (focus mode, scored by the app) |
| `review_practice` *(new)* | post-practice review: the person's answers, correct answers, explanations | attempt API (keys only after completion) |
| `check_in_routine` *(new)* | self-reported check-in card for **today** | `PUT /api/offline-routines/{id}/check-in` |
| `propose_routine_change` *(new)* | editable before/after (days, minutes, pause) | `PUT /api/offline-routines/{id}` |
| `prepare_registration` *(new)* | sessions: live terms, mode, consent → register; initiatives/outdoor: opens the Explore form (eligibility answered by the person) | `POST /api/initiative-sessions/{id}/register` |
| `propose_protection_session`, `propose_usage_reminder` | Shield cards, applied only by the extension's own reply | extension bridge |
| `propose_automation`, `change_automation` *(new: edit/pause/resume/delete)*, `list_automations` | editable cards | `/api/azm/automations` |
| `remember_preference` | memory card | `/api/azm/memory` |
| `draft_community_post`, `find_discussions` | editable draft → real composer; excerpts (untrusted) | Community composer (`?draft=azm`) |
| `search_opportunities`, `open_page` | published records; navigation | read-only |

**Institutions and Admin**

| Role | Tools | Result |
|---|---|---|
| Student | `get_my_assignments`, `explain_task` *(new)* | own tasks, deadlines, rubric and how to submit; never writes the submission |
| Coach | `draft_assignment` *(new)*, `suggest_task_content` *(new)*, `draft_report` *(new)*, `summarize_participation` | assignment draft → **Create assignment form prefilled** (new assignment only); practices from the approved catalog; editable report draft → saved as a **Draft report** through `PUT /api/initiative-reports/...` |
| Supervisor | `find_missing_records` *(new)*, `draft_report`, `summarize_participation` | past sessions with confirmed registrations but no attendance record; factual report drafts |
| Representative | `draft_initiative`, `draft_form` *(new)*, `summarize_participation` | initiative draft → Initiative Builder prefill (length the Representative wrote always wins); form/competition question drafts (copied: those builders are browser-local demos, so nothing is saved) |
| Admin | `moderation_summary` (now with quoted excerpts), `draft_practice_content` *(new: all four families)* | humans decide moderation; practice drafts (section 6) |

**Guards in `AzmAgent`**

- **Crisis words**: a fixed, caring answer (trusted people, 911 Jordan), with no model call.
- **Health and diagnosis questions**: no tools are offered.
- **Records belong to the caller**: every tool result is labelled with whose records they are.
- **Prompt injection** *(new)*: once a tool returns other people's text (Community posts, opportunity titles and descriptions, reported posts, registration titles), the rest of that turn offers **read-only tools only**. Change tools are refused for the turn, and those fields are labelled `untrustedText`. Hidden instructions can therefore never prepare a change; only the person's own message can.
- **Honesty** *(new)*: when an action card is still waiting for the person, a reply that claims it already happened ("has been recorded", "I've opened", "has started") is replaced with a fixed true sentence for that card type. A claim without any card gets one repair round, then an honest fallback.
- **Action first** *(new)*: action/confirmation cards are returned before info cards, and info cards fold under "Show the records behind this". An explicit "start a practice" always includes the Start card.

## 5. The interface (Living Trail, action-first)

Kept: the original Azm portrait and poses (crossfaded), the ivory/sage identity, the vine that carries state, subtle
motion and no character animation. Changed:

- **Compact header**: a 40 px portrait, name, one-line status and three icon buttons (new conversation, settings,
  close). The vine is now the header's lower edge.
- **Sized to content**: the desktop panel docks under the header and grows only as tall as its content (no empty
  canvas). Phones get a bottom sheet (88 dvh max, grab line, 16 px input so iOS does not zoom).
- **Opens with the next step**: `/api/azm/context` (no model) returns the most important real action as a card, for
  example the overdue Weekly Review itself or today's practice, plus suggestions built from records ("I did my 15 minutes
  of reading today", "Explain my last practice"). Suggestions are one sideways-scrolling row, refreshed after each
  confirmed action, and follow-ups come from the cards of the last answer.
- **Hierarchy**: plain answer text → action card (white, hairline, one primary button) → info cards (quiet surface,
  folded when an action exists) → suggestions → composer.
- **States**: idle, guiding (unread Azm notice), thinking/working (seeds + travelling pulse), listening (dedicated
  recording bar), transcribing, speaking (Stop pill), confirm, action, completed (leaf unfurls, greeting pose),
  error/offline (ochre dashed vine, concerned pose). Every confirm button shows busy → the endpoint's own success or
  error text, and errors keep the button for retry.
- **History**: the conversation persists for the tab across pages ("Earlier in this conversation"). Each workspace has its own thread, and
  "New conversation" starts fresh. Text only: buttons from earlier answers are not replayed.
- **Isolation**: threads are keyed to the signed-in person. Signing out (from any page) and arriving at sign-in remove
  every Azm conversation from the tab, and the server revokes this browser's push device.
- **Focus mode**: while a practice (or any dialog) is open, Azm is hidden and `inert`, and Alt+A is ignored.
- **Reduced motion / forced colours**: no pulse travel, unfurl, seeds or waveform movement; selected chips use
  system colours.

Screenshots (real app, disposable database) are in [`azm-evidence/screens/`](azm-evidence/screens/):

| | |
|---|---|
| ![Opening: next step](azm-evidence/screens/01-desktop-open-next-step.jpg) | ![Editable proposal](azm-evidence/screens/02-weekly-review-editable-proposal.jpg) |
| 01 Opens with the overdue Weekly Review as a real card | 02 Editable proposal with the real current plan |
| ![Preview](azm-evidence/screens/03-weekly-review-preview.jpg) | ![Confirmed](azm-evidence/screens/04-weekly-review-confirmed.jpg) |
| 03 The Roadmap's own preview and reasons | 04 Confirmed through the real endpoint |
| ![Thinking](azm-evidence/screens/05-thinking-state.jpg) | ![Answer](azm-evidence/screens/06-answer-with-today-card.jpg) |
| 05 Thinking (compact panel) | 06 Grounded answer with the Today card |
| ![Check-in](azm-evidence/screens/07-routine-checkin-recorded.jpg) | ![Phone](azm-evidence/screens/08-phone-bottom-sheet-history.png) |
| 07 Self-reported check-in, honest wording, recorded | 08 Phone bottom sheet with history |
| ![Settings](azm-evidence/screens/09-settings-notifications.jpg) | ![Offline](azm-evidence/screens/10-ai-offline.jpg) |
| 09 Settings: reminders, quiet hours, push | 10 AI offline: honest, next step still works |
| ![Coach draft](azm-evidence/screens/11-coach-report-draft.jpg) | ![Coach saved](azm-evidence/screens/12-coach-report-saved.jpg) |
| 11 Coach report draft from counts | 12 Saved as a Draft report |
| ![Initiative draft](azm-evidence/screens/13-representative-initiative-draft.jpg) | ![Builder](azm-evidence/screens/14-initiative-builder-prefilled.jpg) |
| 13 Representative initiative draft | 14 Initiative Builder prefilled |
| ![Community draft](azm-evidence/screens/15-community-draft.jpg) | ![Composer](azm-evidence/screens/16-community-composer-prefilled.jpg) |
| 15 Community draft | 16 Real composer prefilled (not posted) |
| ![Admin visual draft](azm-evidence/screens/17-admin-visual-draft-review.jpg) | ![Push on](azm-evidence/screens/18-push-on-for-device.jpg) |
| 17 Admin: Visual Observation draft from designed scene tokens | 18 Push turned on for this device |
| ![Listening](azm-evidence/screens/19-voice-listening-bar.jpg) | ![Preview](azm-evidence/screens/20-voice-transcription-preview.jpg) |
| 19 Listening bar (microphone on) | 20 Transcription preview of real speech |
| ![Spoken request](azm-evidence/screens/21-spoken-request-reminder-card.jpg) | |
| 21 Spoken request → editable reminder card | |

## 6. Practice intelligence (all four families)

| Family | Draft source | Answer key | Extra |
|---|---|---|---|
| Depth Practice | local model: original passage + 4 questions | independent second-pass check; disagreement flagged for the reviewer | — |
| Listening & Recall | same | same | `audioScript` + Piper audio saved for the reviewer |
| Visual Observation & Analysis | **no image is generated**: a scene from DeepSprout's own shape tokens (the tokens the published practices use) | **computed from the grid**; options and answers cannot be edited away from the scene | level 3 (maps, routes, rules) stays hand-designed |
| Reasoning & Digital Judgment | local model: a fictional claim, three fictional sources, four evidence questions with explanations | independent check against claim + sources | no real people, brands, places, news or health claims |

All drafts have the catalog's own fields (level, minutes, response method, validation version, reward cooldown,
reward policy version), so an approved draft can be copied into `App_Data/practices.json` unchanged. Options are
shuffled server-side, so answers spread across positions and the key moves with its option. A draft that fails
validation is retried once, and otherwise nothing is saved. Drafts stay `Draft` rows in `governance.ContentRelease`.
The Admin can **edit**, **approve** (recorded with reviewer and time; the row stays a non-live Draft) or **reject**
(retired). Every step is audited. **Nothing goes live automatically**: the catalog is an embedded resource, so
publication is a reviewed code change. Drafts never touch scores, levels or Garden rewards.

**Post-practice review**: `review_practice` reads a *completed* attempt through the attempt API, which strips keys
and explanations until completion (`DepthPracticeController.State`). The person can ask about each mistake, and
follow-up suggestions offer "Why was question N wrong?". During a scored attempt Azm is hidden (focus mode).

## 7. Voice

- Turn-based: press the microphone, speak, then press ✓ (or ✗ to cancel). It stops automatically at 20 s, with a countdown in the last 5 s.
- While recording, a dedicated bar shows a live red dot, "Listening", the time and **live input levels**. The trigger
  gets a green ring and the status says "Listening · microphone on". The microphone is released as soon as recording ends.
- **Transcription preview** (default): the words land in the box with "Heard you. Check the words, then send." It can be
  turned off in settings to send immediately.
- **Speaking**: only replies to something the person said, or every reply if they turn "read replies aloud" on. Never
  unprompted. A "Speaking · Stop" pill and Escape both stop playback.
- **Failures**: permission blocked, no microphone, nothing heard, audio service offline and playback failure each show
  their own message, and typing always works.
- **Voice selection**: settings list the installed Piper voices, each with "Listen". The choice is saved in
  `PreferencesJson.azm.voice`, and the audio service accepts only installed voice names (path input is refused).

**Measurements** (this machine; CPU int8 for Whisper so the GPU stays with Ollama):

| Test | base.en | small.en |
|---|---|---|
| Piper voices (6), earlier run | WER 0 on 5 of 6 voices, 0.47 s per 6 s clip | no gain |
| **Non-Piper synthetic voice**: the nine Listening practice recordings (macOS "Samantha", 311 s, 936 words) ([evidence](azm-evidence/speech-bench-practices.txt)) | **WER 2.9 %**, 23× real time | **WER 1.1 %**, 8× real time |
| **Real human speech** (owner's laptop microphone, Chrome, one live turn) | First attempt: the recording peaked at only 6.5 % of full scale, the voice-activity filter treated it as silence, and Azm said "I didn't catch any words" honestly. **Fixed**: the audio service now normalises quiet recordings (≤ 20× gain), and the browser asks for automatic gain control. Second attempt: the requested sentence was transcribed **word for word**, then edited in the preview and sent as a spoken turn | (not run on human audio) |

One live human sentence is a smoke test, not a benchmark. `tools/azm-bench/bench_speech.py FOLDER` measures any folder
of recordings with matching `.txt` transcripts, so a proper human-speech word error rate is one command once a few
recordings exist.

**Playback**: a spoken request was answered aloud (Piper synthesis 128 ms, a 3.8 s clip played to its end in Chrome,
then Azm returned to idle). The owner then **heard Azm's voice** (`en_US-lessac-medium`) when the same Piper output was played through Windows. In Chrome it played to the end but was silent, because Chrome's sound is muted on this machine (a local browser setting: tab, site *Sound*, or the Windows volume mixer). English stays the product language, and no multilingual model was downloaded.

## 8. Notifications, automations and Web Push

- **One notification platform**: every Azm notice (and every other DeepSprout notice) is an `ops.Notification` row.
  Push only delivers those rows to devices.
- **Automations** (`reminder`, `weekly-summary`, `new-opportunity`) can be created, **edited** (text/days/time), paused,
  resumed and deleted, from cards or settings. Times are the person's own time zone (`PreferredTimeZone`, else
  Asia/Amman), and the settings show which.
- **No duplicates**: notification event ids are hashes of person + automation + occurrence (or + opportunity) under the
  unique (recipient, event, template) index. A push is claimed per device with a conditional watermark update, so
  concurrent workers or restarts cannot send it twice.
- **Quiet hours and limits**: nothing is sent during quiet hours. A reminder held by quiet hours is still delivered up to
  3 hours late, and after that it expires. There is a daily limit (default 6). Push also waits for quiet hours, and each
  notice has a push lifetime (1–12 h, by type). After that it only shows in-app.
- **Opportunity alerts** fire once per new published initiative or outdoor activity from a verified Institution that
  mentions the topic.
- **Web Push**:
  - **Permission and subscription**: notification permission is requested only when the person presses "Turn on for
    this device". Several devices are allowed (up to 10). Settings list the devices, each can be turned off, and there is a test button.
  - **Endpoints**: submitted endpoints must be `https` on an allow-listed push-service host, and keys are validated. The
    server never returns endpoints or keys.
  - **Cleanup and retries**: 404/410 from the push service revokes the device as `Expired`. Temporary failures back off
    (1 → 60 min), and the device is retired after 8 failures.
  - **Sign-out**: an HttpOnly cookie lets sign-out from any page revoke the device as `SignedOut`.
  - **Lock screen**: the payload carries only a general sentence ("Azm has a reminder for you", "A new opportunity
    matches one of your alerts") and the link `/api/azm/push/open/{id}`, which is authorized again for whoever is signed
    in when it is opened. No Recovery, browsing or personal details ever reach a lock screen.
  - **In-tab notifications**: while a DeepSprout tab is open, an in-tab browser notification is shown only if this device
    is not already receiving push (no double alerts).
- **What push needs**: the DeepSprout server running on this computer. With the browser running but no DeepSprout tab open, Chrome's own
  push service delivers. If the DeepSprout server is shut down, nothing is sent until it starts again; notices created
  meanwhile are then delivered only if still within their lifetime.

## 9. Verification (21 December 2026, disposable `DeepSprout_AzmTest`)

Results: [`acceptance-actions.txt`](azm-evidence/acceptance-actions.txt), [`acceptance.txt`](azm-evidence/acceptance.txt),
[`offline-check.txt`](azm-evidence/offline-check.txt), [`negative-tests-v5-lean-4.txt`](azm-evidence/negative-tests-v5-lean-4.txt).
| Suite | Final result |
|---|---|
| `acceptance-actions.mjs` (all 13 sections, final build) | **83 passed, 5 failed**. All 5 are one test-data cause: every listed account's open Weekly Review had been consumed by earlier runs, so no candidate remained (Azm correctly answered that the next review opens on Saturday 26 December). After widening the candidate list, the **review section passed 10/10** ([rerun](azm-evidence/acceptance-actions-review-rerun.txt)). |
| `acceptance.mjs` (security, search, Shield honesty, reminder delivery after quiet hours, memory, voice round trip) | **21/21 passed** |
| `offline-check.mjs` (AI and audio unreachable) | **13/13 passed** |
| Negative schema tests on a fresh disposable database | **56 PASS, 0 FAIL, 1 INFO** |

The suites cover:

- context without a model;
- the Weekly Review via chat, with preview, confirm and the existing "keep after too much" rule;
- unsupported rescheduling;
- starting a practice and post-practice review;
- routine check-in and change, including cross-user denial;
- session registration with the consent rule and the not-admitted denial;
- automation edit, pause and delete;
- 14 concurrent `PreferencesJson` writes with no lost update;
- a real Representative publish triggering an opportunity alert exactly once;
- prompt injection via an opportunity summary and an approved Community post;
- Coach, Supervisor, Representative and Student flows, including cross-institution denial and staff privacy;
- Admin drafts for all four families with edit, approve and reject;
- push endpoint validation (SSRF refusal), isolation and expired-device cleanup;
- voice selection.

Browser verification (the connected Chrome extension, real UI, desktop 1536 px and 390 px):

| Workflow | Result |
|---|---|
| Opening Azm shows the overdue Weekly Review; answering, adjusting, preview and confirm in the panel | **Pass** (screens 01–04; server rule "keep after too-much" mirrored in the UI) |
| Typed question → grounded answer with Today card; thinking state | **Pass** (05–06) |
| "I finished my reading" → check-in card → recorded (self-reported) | **Pass** (07) |
| Phone layout, history across reload | **Pass** (08) |
| Settings: reminders, quiet hours, push section | **Pass** (09) |
| AI and audio offline | **Pass** (10; API checks all pass) |
| Coach report draft → saved as a Draft report (Reports table count 2 → 3) | **Pass** (11–12) |
| Representative initiative draft → Initiative Builder prefilled | **Pass** (13–14) |
| Community draft → real composer prefilled (not posted) | **Pass** (15–16) |
| Admin Visual Observation draft rendering the designed scene | **Pass** (17) |
| Focus mode during a real practice (state `focus`, inert, hidden, Alt+A ignored) | **Pass** |
| Sign-out clears every Azm conversation from the tab (menu sign-out and Account-page sign-out) | **Pass** |
| Reduced motion | CSS rules in place; **not toggled in the OS** during testing |
| Web Push permission → device registered with Chrome's push service (FCM) | **Pass** after the owner allowed notifications (18). Chrome first auto-blocked the site because an earlier test prompt had been dismissed, and the app reported "Notifications were not allowed" correctly |
| Test push while the tab was open | **Pass**: the owner saw "DeepSprout — Notifications are working on this device." |
| **Push with no DeepSprout tab open, across a server restart** | **Pass**. A reminder fell due at 14:32 UTC while the server was **off**. After restart it was created **once** (14:33:14) and accepted by FCM 10 s later (watermark advanced, 0 failures), and the owner saw "Azm has a reminder for you." with every DeepSprout tab closed ([evidence](azm-evidence/push-restart-check.txt)) |
| Microphone permission, listening bar, quiet-mic failure message, transcription preview, spoken turn → reminder card | **Pass** (19–21). The first attempt failed honestly (mic too quiet) and the gain fix made the second work |
| Spoken reply audible | Played to the end in Chrome (silent: Chrome is muted locally); the same voice was **heard by the owner** through Windows |

Bugs found and fixed during verification:

- **Existing routine endpoint** (`OfflineRoutineController.UpdatePlanActions`) returned **HTTP 500** whenever a change
  added a routine day inside a review week. It modified the list it was enumerating, and a one-line `ToList()` fixes it.
- The model claimed "has been recorded / I've opened / has started" while a card still waited. Fixed by the honesty guard.
- "Move my reminder to 20:30" sometimes became a new reminder. It now becomes an edit of the existing one.
- Representative tools were mixed with personal ones in the Institution workspace. The catalog is now scoped per workspace.
- "Next review opens Saturday 19 December" (a past date). The lookup now uses the next *upcoming* window.
- "Delete my … reminder" was sometimes claimed without a card, and "Let’s practise" (typographic apostrophe) did not get
  the Start card. Explicit start-practice and delete/pause/resume requests now always get their real card, and reminders
  are found by the words the person used.
- Reasoning & Digital Judgment drafts failed the three-sources check too often. The prompt is tighter, and extra sources
  are dropped (fewer than three still fails, and nothing is saved).
- Quiet laptop microphones were treated as silence. Recordings are now normalised before transcription.
- Smaller UI fixes: the Weekly Review preview showed an empty list (the Roadmap's reasons now show there), the panel
  briefly looked empty while health checks ran, and the next-step card could land under a just-asked question.
  Initiative drafts also ignored the requested length.

## 9a. Workspace answers and the answer standard (22 December 2026)

Owner report: signed in as the Nebras Representative, Azm refused "how many students do we have in Web Development
Foundations Spring 2026?" and "who are our coaches?" with "I can only see Rania's own records", and showed long, unrelated cards.

- **Cause.** The system prompt and every tool result said records belong to the signed-in person only, which is right on
  personal pages but wrong on staff, institution and admin pages. No tool returned a student count or staff names.
- **Scope rule per workspace.** On `staff`, `institution` and `admin` pages the prompt and tool results now describe the
  organization's authorized scope. Individual Recovery, Shield, Garden and Azm records stay private.
- **`summarize_participation`** now returns `students` (Accepted, Suspended or Completed applications of active accounts;
  finished cohorts mark applications Completed) and `pendingApplications`, and takes an optional `initiative` name. Fuzzy
  title matching (`AzmTools.MatchTitles`) narrows the card to the cohort that was asked about.
- **New `get_team`.** A Representative gets the names of active Coaches and Supervisors (as on the Team page; `team` card).
  Coaches and Supervisors get counts only.
- **`search_opportunities`** is no longer offered on staff, institution or admin pages.
- **Answer standard, every workspace.** The first sentence answers the question; one or two sentences, under 40 words, no
  preamble or list of limitations. `AzmAgent.Clean` enforces it: at most 3 sentences and 600 characters, cut at a sentence end.
- Evidence: `acceptance-actions.mjs staff` adds the owner's two questions, a word limit and a Supervisor no-names check.
  Run on the disposable `DeepSprout_AzmCheck_20261222` (restored from the 22 December dashboard backup). Also fixed stale
  test URLs (`/login`, `/member/activities`).

## 9b. Calls, welcome, "Azm wants to talk", email notices and the new look (22 December 2026)

Owner request: the voice button was disabled, there was no way to call Azm, the interface needed a creative redesign with
clear information, Azm should welcome the person and say when it wants to talk, and Azm notices should use SMTP.

- **Why the microphone was disabled.** Port 8765 (the audio service) was held by an unrelated Node preview server
  (`%TEMP%\deepsprout-community-preview.cjs`, started from another tool's session). `/health` answered 404, so
  `audioReady` was false and the button went grey with no reason. Now `AzmAudioHealth.Problem` says why in plain words
  (`not running`, `another program is using the voice port`, `different key`), `/api/azm/status` returns it as
  `audioProblem`, the microphone and Call buttons stay pressable and explain the cause with **Check again**, and
  `start-deepsprout.ps1` names the process holding 8765.
- **Call mode** (`azm.js` "call", `azm-stage.js`). Full-screen, hands-free: Azm greets by name (and with the unread notice
  it wanted to talk about), listens, ends the turn after ~1.1 s of silence (voice-activity detection on the live level with
  a noise floor that follows the room), transcribes locally, answers through the same `/api/azm/chat` (same tools, guards
  and allowance), speaks, and listens again. Speaking while Azm talks interrupts it; tapping Azm does too. Mute, Chat
  (the call shrinks to a pill beside the conversation so action cards can be confirmed) and End. Every turn is written
  into the conversation; nothing changes without a press. Voice-minute limits end the call with the reason.
- **Living Azm on the call.** `azm-stage.js` (loaded only when a call starts) plays the **approved Rive rig**
  (`assets/hero-v2/bimo.riv`) with its approved awake/deep-focus motion (`motion-clips.json`); the voice level only leans
  it (sprout sway, head tilt, breathing), "thinking" uses the approved deep-focus pose, and a canvas "bloom" behind Azm
  follows the voice. The still portrait stays if Rive cannot load. **Fix:** `.riv` was not a served static type, so
  `bimo.riv` returned 404 everywhere (also on the hero pages); `Program.cs` now maps `.riv`.
- **Panel redesign.** Header presence with a turning aura and an unread dot; canopy header (drifting dawn light, rising
  seeds, Azm in its aura, a Call button); status chips **AI · Voice · Notices** that explain themselves; a welcome by name
  with four quick actions per workspace; message entrance motion; settings in tabs (Reminders, Notifications, Voice,
  Memory, Chat) with switches. Ivory/sage identity and original art kept; reduced motion and forced colours handled.
- **Welcome and "Azm wants to talk".** Once a day per person a toast greets by name with the one thing that matters now
  (an unread Azm notice, the Weekly Review or today's practice). A new Azm notice shows a toast (Talk now / Open / Later),
  or a browser notification when the tab is in the background without push. Both run on member pages and workspaces.
- **Email notices (SMTP).** No new table: `AzmReminderWorker` queues an `ops.OutboxMessage` (Channel `Email`,
  EventType `Azm.Email`) in the same `SaveChanges` as each Azm `ops.Notification`, when SMTP is configured and the person
  kept **Email me too** on (`PreferencesJson.azm.notify.email`, default on). `AzmEmailWorker` sends it through the existing
  `VerificationEmail` sender (row locking like `WorkflowNotificationWorker`, retries 2 → 60 min, 6 attempts, give-up after
  the notice's lifetime), links `Notification.EmailOutboxMessageId`, and links back through `/api/azm/push/open/{id}`
  (re-authorized on open). Quiet hours and the daily limit apply because they gate the notice itself.
  `POST /api/azm/email/test` sends a test now and returns a masked address.
- **Verified** (disposable `DeepSprout_AzmCheck_20261222`, local SMTP sink, audio service on 8766, never the real
  mailbox): status fields, test email, reminder → bell + email with link, email off — **16/16**. In Chrome: welcome toast,
  panel, chips, tiles, call with real speech from the owner (two spoken turns answered aloud), Rive rig live after the
  `.riv` fix, shrink to pill. Not re-run: the older acceptance suites; phone-width call layout was checked in CSS only.

### 9c. Clarity pass and the drawn Azm (22 December 2026, later)

Owner feedback: the information was hard to read; asked for a new Azm image, better animation and more care for style.
Owner decisions: a **new vector Azm** (recorded in `DESIGN.md`), and keep the **floating card** layout.

- **Drawn Azm** (`azm.js` "Azm, drawn"; `.azm-av` in `azm.css`): a head-and-shoulders SVG of the approved character used in
  the header presence, panel, toasts, call stage and call pill. Moods via `data-mood`: idle (breathing, blinking, sprout
  sway, eyes follow the pointer), listening (head tilt, bigger eyes, green ear lights), thinking (eyes search, a light scans
  the visor), speaking (mouth and visor glow follow the real playback level `--azm-talk`), happy (smiling eyes, hop),
  sad (droop, frown) and guiding (a sparkle by the sprout). Reduced motion freezes it. The call no longer loads the Rive rig;
  `azm-stage.js` only draws the bloom. Original PNG/Rive art is unchanged.
- **Reading structure**: steady panel height; ivory canvas with white cards; real headings instead of uppercase labels;
  15 px answers; solid pine bubbles for the person's words; status pills with distinct tones; quick actions as one list;
  settings tabs over grouped cards; status chips replaced by one amber line shown only when the AI or voice is off.
- **Bugs fixed**: answers were scrolled one header-height too far (the first line was hidden) because `.azm-log` was not the
  offset parent; suggestions were squashed by the flex layout; an expired request token after a server restart now refreshes
  once instead of showing "Please sign in again".
- Checked in Chrome (desktop and a 390 px frame): welcome, answers with cards, settings tabs, call, moods. Impeccable detector:
  one advisory (spring easing), kept on purpose for Azm's own body only.

## 10. Benchmarks kept from the first implementation

Model choice (unchanged): **qwen3.5:4b**. It scored 18/19 on the full scenario battery, with a median of 1.5 s and 5.7 GB of GPU
memory, against 11/19 and 7.9 GB for qwen3:8b. Embeddings: qwen3-embedding:0.6b, similarity floor 0.34 within 0.06
of the best match. Evidence: `scenarios-qwen3.5-4b.txt`, `scenarios-qwen3-8b.txt`.

## 11. Remaining limitations and owner actions

1. **Chrome sound is muted on this machine.** Unmute the tab or site (or Chrome in the Windows volume mixer) to hear spoken replies in the browser. The voice itself was heard through Windows.
2. **Human-speech accuracy** has one successful live sentence, not a word error rate. Record a few sentences with the
   matching text and run `bench_speech.py`.
3. **Development database migration** for push (section 2): backup first, then your go-ahead.
4. **Voice choice** (`en_US-lessac-medium` default) and **voice/model licences** still need your listening and review.
5. **Practice drafts** become live only by adding approved entries to `App_Data/practices.json` in a reviewed change.
6. **Single-date rescheduling** is not a server plan rule. Azm explains this and offers the Weekly Review instead.
7. **Forms and competitions** builders are browser-local demonstrations, so Azm's drafts are copied, not saved.
8. The 4B model still sometimes calls more read tools than needed. Action cards come first and extra records fold away.
   Wording can be imperfect, but cards always show authoritative values.
9. **Digital Shield** with a connected extension was not exercised in this browser (no paired extension). The
   disconnected path is verified.
