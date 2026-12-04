# DeepSprout Digital Shield — local Chrome demonstration

Two capabilities only: **Manual Website Protection** and **Shared Website Usage Reminder**. Normal use stays in this browser. Phase 7A2 adds disposable V5 verification for authenticated pairing, reminder settings and usage sync. Production collection remains disabled. Web Store publication and mobile-app integration are outside this phase.

## Install and pair

1. Run the **DeepSprout.Web** launch profile. It serves `https://localhost:7443`.
2. Sign in as an active Individual and open **Digital Shield** (`https://localhost:7443/src/pages/member/shield/shield.html`).
3. Choose **Download extension**. The ZIP comes from `GET /downloads/deepsprout-shield.zip` and holds only the runtime files of the extension version built with the site. Extract it; `manifest.json` is at the root of the extracted `deepsprout-shield` folder.
4. In Chrome 120 or newer, open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select that folder (not the ZIP). Developers can load this repository folder instead.
5. Reload the Shield page. It reports **Extension detected**. Open the extension from Chrome's puzzle-piece menu, create a five-minute pairing code, copy it and paste it in step 5 of the page's guide. Codes are random, one-use and expire. No fixed extension ID is needed.
6. The page shows **You're all set!** only after the extension confirms the pairing. Review scope and selected domains before starting protection or enabling the reminder.

The page cannot install the extension: it is not published in the Chrome Web Store, so Chrome requires Load unpacked. `https://localhost:7443` and the older loopback test origins `http://127.0.0.1:8897` and `http://localhost:8897` are distinct browser storage origins; pair on the one you use.

Only one Person/origin is actively bound in a browser profile. Pair only to your own account. A new pairing explicitly switches ownership; historical local records remain under their original Person. Local pairing is a demonstration consent boundary, **not authenticated production identity**. Code on the same allowed site origin can impersonate its user if that site is compromised. Extension/local storage is not tamper-resistant.

## Permissions and privacy

- `storage`: owner-bound settings, aggregate usage periods, session/history and pending sync. No full page URLs, queries, unrelated history or content is stored.
- `declarativeNetRequest`: actual document-navigation blocking on selected supported domains only.
- `alarms`: expiry and observation reconciliation when the worker wakes.
- `idle`: detect Chrome-reported input idle and device locking.
- Host access: Instagram, YouTube, TikTok, Facebook, X, Reddit, Snapchat, Netflix, Twitch and Pinterest (and their subdomains). The tab API can identify these granted hosts; there is no broad `tabs`, `history`, `<all_urls>`, scripting or remote-code permission.
- A static content script relays messages only on member routes at the exact origins `https://localhost:7443`, `http://127.0.0.1:8897` and `http://localhost:8897` (`ORIGINS` in `policy.js`, repeated in `bridge.js`). Manifest match patterns cannot express ports; the content script **and** worker reject other ports/origins. No external runtime message listener is exposed. Incognito is disabled.

Shield cannot distinguish Reels/Shorts from other activity on the domain, detect genuine attention, track apps/other devices/browsers, prevent uninstall or provide clinical evidence. Private telemetry is not written to partner/organization records. It never grants a Garden reward.

## Troubleshooting

The Shield page distinguishes **Extension not detected** (no reply from this browser), **Extension detected** (installed, not paired to this account), **Connected**, **Protection active**, **Reminder active**, **Connection interrupted** (a reply stopped or was refused), **Site access needed** and **Account changed**. If two enabled copies answer, the page asks you to remove one. After Load unpacked, extension reload or upgrade, reload the DeepSprout page. An old content-script context becomes disconnected; it must never imply that a cached countdown proves live enforcement. If pairing expired, create a new code. If another account/origin replaced the binding, pair again explicitly.

Use **Refresh status** after restoring site access in Chrome extension details. A rule/permission failure is shown without claiming protection active. **Sync Pending** means a journal write or acknowledgement failed; retry after fixing local storage or reloading stale journal tabs. Extension-local evidence remains available until acknowledged and on subsequent status requests. Disconnecting the member page does not erase history.

For automated verification use the installed Playwright **Chrome for Testing**, with a fresh persistent test profile and `--load-extension`; consumer Chrome can restrict that automation flag. The normal user Chrome profile must never be cleared or reused. See the Round 2D implementation report for actual tested versions, coverage and residual limitations.

## Enforcement and time policy (v0.2.0)

Supported root domains are **instagram.com, youtube.com, tiktok.com, facebook.com, x.com, reddit.com, snapchat.com, netflix.com, twitch.tv, pinterest.com**. Whole hostnames and their subdomains match, on HTTP/HTTPS and any port; `notyoutube.com` and `youtube.com.evil.test` do not match. The native MV3 `declarativeNetRequest` action is **block**, with `requestDomains` and `main_frame`/`sub_frame` resource types. Chrome displays its native `ERR_BLOCKED_BY_CLIENT` navigation result. Already loaded documents/media are not retroactively closed; reload/navigate for enforcement. DeepSprout's local origin is never a selectable blocking target.

The page offers 1–120 whole minutes. The extension validates 5–7200 seconds so controlled acceptance tests can use short intervals. Start/expiry are absolute device timestamps in extension storage. Dynamic rules persist across worker/browser restart. An expiry alarm plus an in-worker short timeout, startup, tab events and verified status requests reconcile rules against that timestamp. Clock rollback exceeding two seconds compared with the last observed wall clock releases the session conservatively; a monotonic deadline also protects a live worker. Clock changes occurring entirely while the browser is shut down cannot be reconstructed perfectly. Chrome can defer alarms while suspended; reconciliation runs when it resumes. This is user-controlled support: **Stop protection early** is explicit and attributed, disconnecting the member account does not silently remove an active block, and Continue Anyway never changes rules. A new explicit pairing to another Person ends an old Person's active session with attribution.

## Observation and reminder algorithm (`active-domain-1`)

A static content script on supported sites requests an observation about once a second while the document is visible and focused. The worker uses the tab, window, document and `chrome.idle.queryState(15)` to check eligibility. It requires the active tab in the focused, non-minimized window, with access to the selected group. Only the normalized selected domain and its elapsed time enter the usage totals. A confirmed interval on an unselected supported domain establishes monitored time and zero selected-site use for that interval. The extension stores no identity or usage for that unselected site. [Chrome Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs) · [Chrome Windows API](https://developer.chrome.com/docs/extensions/reference/api/windows)

Only consecutive eligible samples in the same account, document, tab, window, configuration, local date and timezone count. The wall and monotonic clocks must both advance by at most 2.5 seconds and agree within one second. Recorded time uses the elapsed wall-clock milliseconds. A tab, navigation, window or idle event breaks the interval. A clock rollback excludes intervals that overlap saved observation timestamps. Worker restart starts a new interval. Context changes, throttling, shutdown and suspension can leave gaps in coverage. [Chrome extension worker lifecycle](https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle)

Chrome reports input idle after 15 seconds. The extension includes input-idle time when the active tab is audible and unmuted, because foreground video or audio can be legitimate activity. Silent playback can be undercounted. Locked devices are excluded in every case. Audibility is a recent sound signal and gives no evidence that a person is watching, listening or present. [Chrome Idle API](https://developer.chrome.com/docs/extensions/reference/api/idle) · [Chrome Tabs API](https://developer.chrome.com/docs/extensions/reference/api/tabs)

The period key is local `YYYY-MM-DD|IANA timezone`. A change of date or timezone breaks the current interval. Insights combines one installation's timezone fragments into one calendar-day total. Its local journal retains prior installations and uses one installation per date when records overlap, preferring the latest one with observations. It has no evidence for deduplicating simultaneous activity across installations or devices. The existing extension retains 62 period records and 120 general history events per Person. Each measured configuration records its effective time, timezone, selected domains, enabled state, threshold and monitored duration inside the existing period. Older records with unavailable configurations still contribute their usage totals. Up to 20 owners are retained in a demo profile.

The web form offers 1–240 whole minutes for one shared selected-site threshold. The extension accepts 5–14400 seconds for bounded testing. The observation opt-in remains tied to enabling the reminder. The reminder sums the current group's eligible seconds for the local calendar date, including previous observations of websites still in the group. The next eligible selected-site interval checks the threshold against the new configuration. A website added later contributes only the intervals recorded for it. The notification and its configuration are saved before the popup opens. Continue Anyway acknowledges the event and eligible tracking resumes when the selected website is foregrounded. Back to DeepSprout opens the bound origin's Recovery Plan. A given local date allows one reminder per owner and installation, including after reload, restart or a same-day timezone change. A different date starts a new counter. Active manual protection for the current site takes precedence and reminder actions leave the protection rules in place.

## Synchronization and identity

The handshake reports actual version/capabilities, and a successful pair issues a random Person/origin-bound token. Every privileged member command validates sender origin, top-level context, Person and token. The popup's internal controls cannot be called through the web relay. Observing websites can only request their own observation and cannot read personal aggregates or invoke blocking. Public hello contains no personal data.

The extension returns an installation ID and monotonic snapshot sequence. DeepSprout validates and appends a snapshot in the existing private Person journal, then acknowledges the sequence. A failed write never reports sync success. Repeat snapshots are idempotent, stale sequences rejected, unacknowledged local evidence retained. A closed member page stops synchronization, **not** authorized local observation. A detected account/role change on an open member page detaches the old binding; an explicit new popup code is required for another account. No old owner's totals are returned to the new one. This is local demonstration authorization, not protection against someone controlling the browser or same-origin application code.

Real observations use the device's calendar, separately from the planner's personal demo clock. Insights excludes historical seeded telemetry, shows partial periods and missing data, and withholds unsupported cross-period change claims. Extension events do not complete a practice, approve assigned work, alter a Recovery schedule, create a Lab result or award Garden growth.

Digital Usage shows the average per observed calendar day. The current evidence supports partial coverage only, so percentage trends remain unavailable. A future comparison policy would need equal-length windows, a nonzero previous average, the same website scope and measurement method, and a way to match monitoring coverage while excluding the still-open current day. The owner needs to approve the coverage matching rule and minimum comparable evidence before enabling trends.

### Disposable server verification

The verification flow uses the existing narrow loopback origins. The application must be in Development with `Shield__DisposableVerification=true`, a loopback request and a local `DeepSproutOnboardingTest_<random GUID>` V5 database. The integration suite creates this database. The normal demo works without this flag. Do not set it for a deployed site or point it at a named database.

An authenticated Individual chooses verification when submitting a fresh popup code. A five-minute server challenge is consumed once for that Individual and installation. The isolated Chrome relay submits the installation credential to the same origin using the current Identity session and antiforgery token. SQL keeps its SHA-256 hash. Revocation leaves prior accepted evidence private and prevents further writes with the old credential. Pairing again starts a new verification installation.

The verification queue starts with new eligible observations after pairing. It shares the local observer but has separate counters, sequence and acknowledgement. It sends selected domain codes, whole eligible seconds, local date and timezone. One batch covers one scope and one local day. Unacknowledged whole seconds remain pending and retry in order. A failed save or a missing acknowledgement never clears the pending batch. Insights shows accepted batches with partial coverage alongside the separately labeled local demo, without treating missing time as zero. SQL acceptance does not verify human attention or active Chrome rules. The native extension still owns its protection status and local protection history.

Before any production collection, the owner must approve the specific consent notice and choice, the data fields and purpose, retention duration, revocation and deletion, installation replacement, and cross-device behavior. A deployed HTTPS origin and distribution/pairing configuration also need approval. The disposable opt-in and local demo bounds are not production policy.

## Reproduce acceptance

`tests/shield-https-verification.mjs` drives the downloaded ZIP in an isolated Chromium profile against a running site (default `https://localhost:7443`; run the site with a disposable V5 database and `Smtp__Host=` empty): download and extraction, HTTPS pairing, native blocking and expiry, the shared reminder with Continue Anyway and Back to DeepSprout, and negative cases. Run it with `node --use-system-ca tests/shield-https-verification.mjs`.

Run the Digital Usage checks individually because the browser suites share loopback port 8897.

```sh
node --test tests/client/digital-usage.test.mjs tests/client/round2d-shield.test.mjs
node tests/client/insights-redesign-browser.test.cjs
node --test tests/client/digital-usage-extension.test.mjs
```

Older suites:

From the repository root with Playwright and Chrome for Testing installed:

```sh
BASE_URL=http://127.0.0.1:8897 SHOTS_DIR=/private/tmp/deepsprout-shield-check node tests/client/round2d-extension.test.cjs
node --test tests/client/round2d-shield.test.mjs
```

The browser suite creates a disposable persistent profile and a local HTTPS fixture, maps supported hostnames to it **only inside that test browser**, and never requests real social-site content. It creates a temporary self-signed certificate using `openssl`; certificate bypass is only a test-browser flag. Actual native blocking/reminder execution is distinguished from deliberate native API fault injection and model coverage in the report. Do not use these testing flags with a normal personal browser profile.

Run observation acceptance by itself: other test browser windows can take focus and correctly make intervals ineligible. OS idle/lock, real overnight rollover, physical suspension and other operating systems require the manual edge protocol in the implementation report; they are not established by model tests. Long full-page screenshots can show compositor artifacts after headless browser restart, so 390px visual QA also uses ordinary viewport captures.

For Phase 7A2, run `node --test --test-name-pattern="Shield native Chrome|Shield verification" tests/onboarding-integration.test.mjs` after building the solution. The authenticated native check uses Playwright Chrome for Testing, the checked-in extension, an unused loopback port 8897 and a newly generated profile. The API checks and native browser share a fresh V5 fixture database. Set `DEEPSPROUT_NATIVE_SHIELD_IDLE=1` to require Chrome's actual idle signal on an active, unlocked workstation. The default regression supplies a controlled idle signal so it can run unattended. Blocking, the extension, the browser relay and SQL are exercised in either mode.
