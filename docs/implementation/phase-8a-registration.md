# Phase 8A registration and Institution verification

## Setup

Configure these values with .NET User Secrets for Development or your deployment secret store. Each row shows the environment-variable equivalent. Use a mailbox and sender identity authorized by your SMTP provider.

| User Secrets key | Environment variable | Value |
| --- | --- | --- |
| `Smtp:Host` | `Smtp__Host` | Provider SMTP hostname |
| `Smtp:Port` | `Smtp__Port` | Provider SMTP port |
| `Smtp:Security` | `Smtp__Security` | `StartTls` or `ImplicitTls` as specified by the provider |
| `Smtp:Username` | `Smtp__Username` | SMTP username if required |
| `Smtp:Password` | `Smtp__Password` | SMTP password or app password if required |
| `Smtp:SenderEmail` | `Smtp__SenderEmail` | Authorized sender address |
| `Smtp:SenderName` | `Smtp__SenderName` | Sender display name, defaults to DeepSprout |
| `Smtp:PublicOrigin` | `Smtp__PublicOrigin` | Canonical HTTPS origin without a path |
| `InstitutionEvidence:Directory` | `InstitutionEvidence__Directory` | Persistent, access-controlled directory outside the public web root |
| `InstitutionEvidence:ClamScanPath` | `InstitutionEvidence__ClamScanPath` | Absolute path to an installed, maintained ClamAV scanner |

Store deployment Data Protection keys on persistent protected storage. A link must reach the same application and key ring that issued it. `EmailVerification:TokenLifetimeSeconds` defaults to 86400 seconds. Local Development can use `Loopback` against an unauthenticated loopback SMTP test sink. See the [ASP.NET Core Identity confirmation documentation](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/accconfirm?view=aspnetcore-10.0).

Configure current ClamAV signatures and verify the scanner under the application's service account. Files stay quarantined when the scanner is unavailable or returns an inconclusive result. The Admin can request replacement evidence once screening is operational. Secure and back up the private storage directory separately from public static assets. The development fallback lives under the web project's ignored `obj` directory.

## How the flow works

- `AccountController.Register` uses the existing Person and Identity transaction. Partner intent skips creation of the Individual profile and leads to email verification. A returning applicant signs in with the existing account.
- `AccountController.Email` handles Identity confirmation and authenticated resend. Confirmation links carry proof in the browser fragment, which is submitted in an antiforgery-protected POST. The proof never establishes a signed-in session. Resend is limited per account.
- `InstitutionEvidence.Stage` checks the format and structure of one PDF or DOCX up to 5 MB, stores it under a random private key, and screens it. The case links to one `SecureFile`. A replacement invalidates and removes the previous stored copy after the transaction commits.
- `InstitutionsController.Save` serializes submissions and stores the claims, declaration, active evidence reference and audit history in V5. MoreInfo lets the applicant resubmit the existing case. The case model supports submitted applications and follow-up rounds. The pre-submission review keeps unsaved edits in the current page.
- `InstitutionsController.Decide` checks current Admin authority, the case row version, confirmed applicant email and document availability. Approval requires the Admin to record a review basis and attest to both legitimacy and Representative authority. The transaction verifies the Organization and activates one scoped membership, with audit and an in-app notification.
- `OutdoorActivitiesController.Publish` requires the organizer's affirmative declaration and records it with the published revision in the existing audit event. Published history is readable under the previous policy. The declaration records the Institution's acceptance of responsibility.

SMTP loopback testing exercises the actual protocol and Identity token handler. Production SMTP delivery and production ClamAV operation require their configured services and an observed verification run. Integration approval tests use an explicitly cleared evidence fixture in a disposable database.

See the [ClamAV scanning manual](https://docs.clamav.net/manual/Usage/Scanning.html) for scanner setup.
