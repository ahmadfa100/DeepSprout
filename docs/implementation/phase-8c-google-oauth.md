# Phase 8C Google sign-in

## Local configuration

DeepSprout's Development launch profile listens at `https://localhost:7443` with the trusted ASP.NET Core development certificate. The Google **Web application** OAuth client's authorized redirect URI must include `https://localhost:7443/signin-google`. Open the site using the same host and port.

Store both of these keys in **DeepSprout.Web** User Secrets, then restart the web process. The production equivalents are environment-secured variables.

| Development key | Deployment key |
| --- | --- |
| `Authentication:Google:ClientId` | `Authentication__Google__ClientId` |
| `Authentication:Google:ClientSecret` | `Authentication__Google__ClientSecret` |
| Optional local override `Authentication:Google:PublicOrigin` | Required `Authentication__Google__PublicOrigin` |

Use the exact HTTPS public origin in deployment and register that origin plus `/signin-google` in Google Cloud. Keep the public URL and the origin ASP.NET Core sees in agreement when terminating HTTPS at a proxy. Persist Data Protection keys so the instance that receives the callback can read state issued by the application.

Chrome can use Secure cookies on the configured loopback origin. The OAuth correlation and temporary external cookies still require Secure and HttpOnly. The Development HTTP exception applies to the configured literal loopback address. If you use an HTTPS Development origin instead, trust the local certificate, set `Authentication:Google:PublicOrigin` to that origin, bind the app to it, and register its exact `/signin-google` URL in Google Cloud. The Google buttons appear when both configuration keys are present and the page is served from the configured origin.

## Account behavior

- `GoogleSignIn` configures Microsoft's Google middleware, its state and correlation cookie, PKCE, and an eight-minute external cookie. The application requests identity scopes and does not persist provider access or refresh tokens.
- `AccountController.GoogleComplete` reads the validated external identity and looks it up by Google's stable subject in `AspNetUserLogins`. A linked active account gets the existing DeepSprout JWT session.
- `GoogleRegister` records consent and creates the Person, Identity, and provider link in one transaction. Individual accounts receive the existing onboarding profile. Partner-only accounts continue to Institution intake through the existing email confirmation gate. DeepSprout accepts Google's verified email for Gmail and Google Workspace. Other Google email addresses use the existing DeepSprout email confirmation path for email-dependent permissions.
- When a Google sign-in matches an existing password account, DeepSprout asks for the account password once in the same flow. After confirmation, DeepSprout connects Google's stable subject and redirects to the account's normal destination. **Account security** also supports linking from a signed-in session and requires a fresh password check.
- Google sign-in grants account access. Institution approval and staff invitations continue to enforce their existing SQL verification and authorization rules.

See the [Microsoft Google middleware guide](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/social/google-logins?view=aspnetcore-10.0) and [Google's identity claims guide](https://developers.google.com/identity/openid-connect/openid-connect).

## Verification

The test-only Google fixture drives the real middleware against a loopback provider with a fresh disposable V5 database. It verifies browser cookies, state, PKCE, linking, consent, duplicate registration, logout and workspace authorization. Live Google verification requires the existing credentials to be visible to the web process and an authorized test account to complete Google's sign-in in the browser.
