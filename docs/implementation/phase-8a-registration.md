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
| `InstitutionEvidence:ClamDatabaseDirectory` | `InstitutionEvidence__ClamDatabaseDirectory` | Absolute path to the current ClamAV signature database. Omit when the scanner's packaged default is configured |

Store deployment Data Protection keys on persistent protected storage. A link must reach the same application and key ring that issued it. `EmailVerification:TokenLifetimeSeconds` defaults to 86400 seconds. Local Development can use `Loopback` against an unauthenticated loopback SMTP test sink. See the [ASP.NET Core Identity confirmation documentation](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/accconfirm?view=aspnetcore-10.0).

Files stay private and quarantined when the scanner is unavailable or returns an inconclusive result. The application checks for pending uploads every 30 seconds and retries against their original bytes. After a clean result, the existing case gains authorized review and download access. Check application logs for scanner startup, database, timeout, verdict, and private storage diagnostics.

### Local Windows development

Install the [official ClamAV Windows package](https://docs.clamav.net/faq/faq-win32.html). Copy its `conf_examples/freshclam.conf.sample` to `freshclam.conf`, remove the `Example` directive, set an absolute `DatabaseDirectory` and enable `DatabaseMirror database.clamav.net`. Run `freshclam.exe --config-file=<absolute-freshclam.conf>` and point the application at the resulting signatures.

```powershell
dotnet user-secrets set "InstitutionEvidence:ClamScanPath" "<absolute-clamscan.exe>" --project src/DeepSprout.Web
dotnet user-secrets set "InstitutionEvidence:ClamDatabaseDirectory" "<absolute-database-directory>" --project src/DeepSprout.Web
& "<absolute-clamscan.exe>" "--database=<absolute-database-directory>" --no-summary tests/fixtures/institution-evidence/word-export.pdf
```

Start the `DeepSprout.Web` Development profile. A successful upload logs `ClamAV cleared Institution evidence` and links the case to an available document.

### Production deployment requirements

Provision a supported ClamAV package and schedule official signature updates with FreshClam. Verify a clean synthetic PDF under the same OS identity and configuration as the web process. Grant that identity execution access to ClamAV, read access to the signature database, and read/write access to private evidence storage. Back up private files with the application database and monitor scanner errors. Use persistent protected storage outside both the deployment directory and the public web root.

## How the flow works

- `AccountController.Register` uses the existing Person and Identity transaction. Partner intent skips creation of the Individual profile and leads to email verification. A returning applicant signs in with the existing account.
- `AccountController.Email` handles Identity confirmation and authenticated resend. Confirmation links carry proof in the browser fragment, which is submitted in an antiforgery-protected POST. The proof never establishes a signed-in session. Resend is limited per account.
- Step 4 validates one PDF or DOCX up to 5 MB. The receipt is bound to the applicant and application draft and expires after 20 minutes by default. Keep validation and submission on the same application instance because pending documents are held in bounded process memory. Final submission stores the accepted bytes under a random private key and links one `SecureFile`. A replacement removes the previous stored copy after the transaction commits.
- `InstitutionsController.Save` serializes submissions and stores the claims, declaration, active evidence reference and audit history in V5. MoreInfo lets the applicant resubmit the existing case. The case model supports submitted applications and follow-up rounds. The pre-submission review keeps unsaved edits in the current page.
- `InstitutionsController.Decide` checks current Admin authority, the case row version, confirmed applicant email and document availability. Approval requires both legitimacy and Representative-authority attestations. The transaction verifies the Organization and activates one scoped membership, with audit and an in-app notification. Rejection requires a reason and shares it with the applicant.
- `OutdoorActivitiesController.Publish` requires the organizer's affirmative declaration and records it with the published revision in the existing audit event. Published history is readable under the previous policy. The declaration records the Institution's acceptance of responsibility.

SMTP loopback testing exercises the actual protocol and Identity token handler. Production SMTP delivery and production ClamAV operation require their configured services and an observed verification run. Integration approval tests use an explicitly cleared evidence fixture in a disposable database.

See the [ClamAV scanning manual](https://docs.clamav.net/manual/Usage/Scanning.html) for scanner setup.
