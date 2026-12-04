# Phase 8C Facebook sign-in and Gmail SMTP

## Gmail SMTP configuration

The existing Phase 8A sender (`Services/VerificationEmail.cs`, MailKit) delivers DeepSprout confirmation links. It reads these **DeepSprout.Web** User Secrets keys. Deployment uses the matching `Smtp__*` environment variables.

| Key | Gmail value |
| --- | --- |
| `Smtp:Host` | `smtp.gmail.com` |
| `Smtp:Port` | `587` |
| `Smtp:Security` | `StartTls` |
| `Smtp:Username` | The Gmail address |
| `Smtp:Password` | A 16-character Google **App Password**. Do not use the account password. |
| `Smtp:SenderEmail` | The same Gmail address |
| `Smtp:SenderName` | `DeepSprout` |
| `Smtp:PublicOrigin` | Development: `https://localhost:7443`. Deployment: the public HTTPS origin. |

`StartTls` fails when the server does not offer STARTTLS. MailKit validates the certificate against the operating system trust store. Each attempt is limited to 15 seconds and is not retried automatically. A failure logs only the exception type. It never logs the address, message, token or password. App Passwords require 2-Step Verification on the Google account. See [Sign in with app passwords](https://support.google.com/accounts/answer/185833).

A Development `Smtp:PublicOrigin` of `https://localhost:7443` creates links that work only on the computer running DeepSprout. The six-digit code works wherever the person is signed in. Use a public HTTPS origin before you send links to people on other devices.

### Six-digit code and link

Each verification email contains a six-digit code and a confirmation link. The code comes from Identity's built-in `Email` token provider (`TokenOptions.DefaultEmailProvider`). It is a time-based code tied to the account's security stamp and email address, so nothing is stored in the database. It expires after a few minutes. `POST /account/verify-email/code` accepts it for the signed-in account. Antiforgery protects the request, and the `verification-code` rate limit allows five attempts per account every 15 minutes. The link uses the standard Identity confirmation token, which is valid for `EmailVerification:TokenLifetimeSeconds` (24 hours by default), and works on any device. Both paths confirm through `UserManager.ConfirmEmailAsync` and record `Person.EmailVerifiedAtUtc` in the same transaction.

**Send code** reports `sent` only when the SMTP server accepts the message. It reports `failed` when the provider refuses or cannot be reached, and `unavailable` when SMTP is not configured. After a successful send there is a 60-second cooldown, and the `verification-email` limit allows three sends per account per hour.

Both Individual and Partner registration send the confirmation link. Individual onboarding does not wait for it. Partner Institution intake, staff invitations and Institution approval continue to require `EmailConfirmed`. Account security shows the confirmation status and a link to request a new email.

`tests/DeepSprout.SmtpVerification` checks the configuration without printing secrets.

```
dotnet run --project tests/DeepSprout.SmtpVerification -- check
dotnet run --project tests/DeepSprout.SmtpVerification -- tls
dotnet run --project tests/DeepSprout.SmtpVerification -- diagnose
dotnet run --project tests/DeepSprout.SmtpVerification -- send <owner-controlled address>
```

`diagnose` shows the server's replies to connect and authentication only. A `535 5.7.8 Username and Password not accepted` reply means Google rejected the App Password.

## Facebook configuration

| Development key | Deployment key |
| --- | --- |
| `Authentication:Facebook:AppId` | `Authentication__Facebook__AppId` |
| `Authentication:Facebook:AppSecret` | `Authentication__Facebook__AppSecret` |
| Optional `Authentication:Facebook:PublicOrigin` | Required `Authentication__Facebook__PublicOrigin` |

The Development origin defaults to `https://localhost:7443`, which is the launch profile URL. The callback is the origin plus `/signin-facebook`. The Facebook button appears only when both keys are present and the page is served from that exact origin.

In Meta for Developers, enable **Facebook Login for Web**. Add the exact callback, for example `https://deepsprout.example/signin-facebook`, under **Valid OAuth Redirect URIs**. Meta enforces HTTPS for redirect URIs. While the app is in Development mode, Meta also accepts `localhost` redirects. Only app roles (Admin, Developer, Tester) can sign in until the app is Live. The app requests the `email` permission and Meta's default `public_profile`. Going Live requires a Privacy Policy URL and a data-deletion URL or callback.

## Account behavior

- `FacebookSignIn` configures Microsoft's Facebook middleware with state, a correlation cookie, `appsecret_proof`, an eight-minute temporary external cookie, the `name` and `email` fields, and `SaveTokens = false`. A cancelled dialog goes to `/account/facebook/cancelled`. Other provider errors go to `/account/facebook/unavailable`.
- `AccountController.Facebook` looks up the account by Facebook's app-scoped user id in `AspNetUserLogins`. A linked active account receives the existing DeepSprout JWT session.
- An email from Facebook only pre-fills the registration form. When Facebook omits it, the person enters an address. New accounts start with `EmailConfirmed = false` and receive the DeepSprout confirmation link.
- When the email belongs to an existing account, DeepSprout asks for that account's password before connecting Facebook and never merges automatically. An account without a password signs in its usual way, then connects Facebook from **Account security** after a fresh password check. Linking never confirms an email.
- Facebook sign-in grants account access only. Roles, Institution membership, staff appointments and Admin authority come from their existing SQL workflows.

See the [Microsoft Facebook middleware guide](https://learn.microsoft.com/en-us/aspnet/core/security/authentication/social/facebook-logins) and [Facebook Login documentation](https://developers.facebook.com/docs/facebook-login/).

## Verification

`tests/facebook-oauth-verification.mjs` runs the real middleware through the `DeepSprout.FacebookVerification` hosting fixture. It uses a loopback fake Meta provider, a loopback SMTP sink and a fresh disposable V5 database. A live Meta round trip requires valid Meta configuration and an authorized test account signing in through the browser.

## Partner application

`/partner/application` (`PartnerController`) is the dedicated Partner page. A visitor who is not signed in goes to Partner registration, and the return URL is kept. An account without a confirmed email goes to `/account/verify-email?partner=true`. The page then guides the applicant through Institution details, conditional official evidence (one PDF or DOCX, up to 5 MB), review and submission. It calls the existing `/api/institutions` endpoints, which still enforce every rule. When an application exists, the page shows its SQL status: Pending verification, More information needed (resume and replace evidence), Not approved, or Approved (link to the Representative workspace). Password, Google and Facebook Partner sign-ups all continue to this page. An Individual account can apply here without changing its Individual data.

## Local development URL

Run the **DeepSprout.Web** launch profile. It serves `https://localhost:7443` with the trusted ASP.NET Core development certificate. Register these exact redirect URIs:

- Google Cloud OAuth client: `https://localhost:7443/signin-google`
- Meta Facebook Login, Valid OAuth Redirect URIs: `https://localhost:7443/signin-facebook`
