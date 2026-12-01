# External guidance wording approval

Phase 7B1 publishes one rule-based next step for the current Individual. The server chooses the action and its link using the same Recovery, practice and review rules that the destination enforces. Home and Insights identify the wording as rule-based. Guidance reads saved records and writes nothing.

## Proposed purpose and fields

A future model may rephrase the reason for a recommendation that the application has already selected. The proposed request contains only the action type, an allowlisted reason category, an allowlisted source category and the display language. The current language is English. Even those categories can reveal coarse personal state, so external use requires explicit approval. The server constructs the request.

Keep identities, credentials, dates, routes, record IDs, raw Quick Setup answers, private plans, scores, Lab records, Shield evidence, submissions, notes, incident records, attachments, and chat history outside the contract. Prompts and generated explanations should stay out of application logs. This phase has no outbound transport, history store, provider package or credential requirement.

## Output and fallback

The proposed response contains a single plain-text explanation. The application keeps the original action, link and source. A future integration must validate the response shape and length, reject URLs, HTML and unsupported claims, and check the wording against the allowed facts before displaying it as text. Reject claims of progress, achievement, scores, guaranteed results or clinical outcomes that the explanation is unauthorized to make. Use the rule-based wording whenever consent is missing, generation fails, or output cannot be validated.

## Owner decisions before enabling any provider

- Approve the provider, model and exact fields it may receive for this purpose.
- Approve the consent choice, withdrawal behavior, external processing and retention policy.
- Set usage limits and a cost budget.
- Approve the safe output rules, validation, errors and fallback behavior.

`Guidance:ExternalWordingEnabled` defaults to false. Until an approved integration exists, setting it to true records a startup warning and leaves the same rule-based wording available. It opens no network or browser entry point.
