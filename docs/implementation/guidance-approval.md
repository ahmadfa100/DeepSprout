# External guidance wording approval

Phase 7B1 publishes one rule-based next step for the current Individual. The server chooses the action and its link using the same Recovery, practice and review rules that the destination enforces. Home and Insights identify the wording as rule-based. Guidance reads saved records and writes nothing.

## Proposed purpose and fields

A future model may rephrase the reason for a recommendation that the application has already selected. The proposed request contains only the action type, an allowlisted reason category, an allowlisted source category and the display language. The current language is English. Even those categories can reveal coarse personal state, so external use requires explicit approval. The server constructs the request.

Keep identities, credentials, dates, routes, record IDs, raw Quick Setup answers, private plans, scores, Lab records, Shield evidence, submissions, notes, incident records, attachments, and chat history outside the contract. Phase 7B2 adds a loopback Development connection to Google Gemini without an AI history store or provider package. Prompts, responses and credentials stay out of DeepSprout logs.

## Output and fallback

Gemini selects a short explanation from a fixed set of approved phrases for the current reason category. The application accepts only an exact match for that category from a completed text response. It keeps the original action, link and source. Refused, missing or unavailable text leaves the rule-based explanation in place.

## Local verification

Use an isolated adult developer demo with synthetic data. Make it available to the designated developer on localhost only. Set `Gemini:DemoSubject` in the Web project's User Secrets to the demo account's SQL public GUID. The signed-in demo account can read its own `subject` from `/api/onboarding`. Use the GUID portion after `server-`. The API key stays under `Gemini:ApiKey` in User Secrets. `Gemini:Model` defaults to `gemini-3.8-flash`.

Development enables `Guidance:ExternalWordingEnabled`. Without the designated account and credential, Home and Insights use ordinary guidance. Production always disables Gemini. Each confirmed local request sends four fixed categories over the Interactions API with `store:false`, an eight-second timeout and a short output budget. The per-person limit is three provider attempts per UTC day in memory. A server restart resets that limit.

Run the offline checks with `dotnet run --project tests/DeepSprout.GeminiVerification --no-build`. The browser regression uses a separate test-host assembly and a fake transport. For a live check with fixed synthetic facts, run `dotnet run --project tests/DeepSprout.GeminiVerification --no-build -- smoke`. Only the smoke test retries HTTP 503. It makes at most three attempts with backoff and honors a longer `Retry-After` up to its 30-second wait budget. It reports only credential availability, model, safe status categories and validation.

The Interactions API returns the `steps` schema by default. Google retired the legacy schema and ignores the `Api-Revision` header. The exact phrase allowlist limits Gemini to choosing predefined wording. [Google's Interactions API migration guide](https://aistudio.google.com/docs/interactions-breaking-changes-may-2026).

Google restricts Gemini API use in apps likely to be accessed by minors and warns that content sent through unpaid services can be used to improve Google products. Keep production disabled while DeepSprout serves its current audience and the owner reviews eligibility, processing and rollout. See [Google's Gemini API terms](https://aistudio.google.com/docs/terms) and [Interactions API documentation](https://aistudio.google.com/docs/interactions-overview).

## Owner decisions before enabling any provider

- Approve the provider, model and exact fields it may receive for this purpose.
- Approve the consent choice, withdrawal behavior, external processing and retention policy.
- Set usage limits and a cost budget.
- Approve the safe output rules, validation, errors and fallback behavior.
