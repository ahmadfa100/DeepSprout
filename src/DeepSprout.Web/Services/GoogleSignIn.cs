using System.Security.Claims;
using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Google;

namespace DeepSprout.Web.Services;

public sealed class GoogleSignIn(IConfiguration configuration, IWebHostEnvironment environment)
{
    internal const string External = "DeepSprout.GoogleExternal";
    internal const string Provider = GoogleDefaults.AuthenticationScheme;
    internal const string CallbackPath = "/signin-google";
    internal const string VerifiedEmail = "google:email_verified";
    internal const string HostedDomain = "google:hosted_domain";

    private readonly Uri? origin = ReadOrigin(configuration, environment.IsDevelopment());
    private readonly string? clientId = configuration["Authentication:Google:ClientId"];
    private readonly string? clientSecret = configuration["Authentication:Google:ClientSecret"];
    private bool Configured => origin is not null && !string.IsNullOrWhiteSpace(clientId) && !string.IsNullOrWhiteSpace(clientSecret);

    public bool CanStart(HttpRequest request) =>
        Configured && !request.PathBase.HasValue && request.Scheme == origin!.Scheme &&
        string.Equals(request.Host.Value, origin.Authority, StringComparison.OrdinalIgnoreCase);

    internal void AddTo(AuthenticationBuilder authentication)
    {
        authentication.AddCookie(External, options =>
        {
            options.Cookie.Name = "__Host-DeepSprout.GoogleExternal";
            options.Cookie.Path = "/";
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Lax;
            options.Cookie.IsEssential = true;
            options.ExpireTimeSpan = TimeSpan.FromMinutes(8);
            options.SlidingExpiration = false;
        });
        if (!Configured) return;

        authentication.AddGoogle(options =>
        {
            options.ClientId = clientId!;
            options.ClientSecret = clientSecret!;
            options.SignInScheme = External;
            options.CallbackPath = CallbackPath;
            options.CorrelationCookie.SecurePolicy = CookieSecurePolicy.Always;
            options.RemoteAuthenticationTimeout = TimeSpan.FromMinutes(8);
            options.UsePkce = true;
            options.SaveTokens = false;
            options.ClaimActions.Remove(ClaimTypes.NameIdentifier);
            options.ClaimActions.MapJsonKey(ClaimTypes.NameIdentifier, "sub");
            options.ClaimActions.MapJsonKey(VerifiedEmail, "email_verified");
            options.ClaimActions.MapJsonKey(HostedDomain, "hd");
            options.Events.OnRemoteFailure = context =>
            {
                // A provider error may contain transient credentials. Return a generic local message.
                context.HandleResponse();
                context.Response.Redirect("/account/google/unavailable");
                return Task.CompletedTask;
            };
        });
    }

    private static Uri? ReadOrigin(IConfiguration configuration, bool development)
    {
        var value = configuration["Authentication:Google:PublicOrigin"];
        if (string.IsNullOrWhiteSpace(value) && development) value = "https://localhost:7443";
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.UserInfo.Length != 0 ||
            uri.PathAndQuery != "/" || uri.Fragment.Length != 0) return null;
        if (uri.Scheme == Uri.UriSchemeHttps) return uri;
        return development && uri.Scheme == Uri.UriSchemeHttp && uri.Host == "127.0.0.1" ? uri : null;
    }
}
