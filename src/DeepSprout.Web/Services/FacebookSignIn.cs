using Microsoft.AspNetCore.Authentication;
using Microsoft.AspNetCore.Authentication.Facebook;

namespace DeepSprout.Web.Services;

public sealed class FacebookSignIn(IConfiguration configuration, IWebHostEnvironment environment)
{
    internal const string External = "DeepSprout.FacebookExternal";
    internal const string Provider = FacebookDefaults.AuthenticationScheme;
    internal const string CallbackPath = "/signin-facebook";

    private readonly Uri? origin = ReadOrigin(configuration, environment.IsDevelopment());
    private readonly string? appId = configuration["Authentication:Facebook:AppId"];
    private readonly string? appSecret = configuration["Authentication:Facebook:AppSecret"];
    private bool Configured => origin is not null && !string.IsNullOrWhiteSpace(appId) && !string.IsNullOrWhiteSpace(appSecret);

    // The button only appears on the exact origin registered in Meta, so the callback URL always matches.
    public bool CanStart(HttpRequest request) =>
        Configured && !request.PathBase.HasValue && request.Scheme == origin!.Scheme &&
        string.Equals(request.Host.Value, origin.Authority, StringComparison.OrdinalIgnoreCase);

    internal void AddTo(AuthenticationBuilder authentication)
    {
        authentication.AddCookie(External, options =>
        {
            options.Cookie.Name = "__Host-DeepSprout.FacebookExternal";
            options.Cookie.Path = "/";
            options.Cookie.HttpOnly = true;
            options.Cookie.SecurePolicy = CookieSecurePolicy.Always;
            options.Cookie.SameSite = SameSiteMode.Lax;
            options.Cookie.IsEssential = true;
            options.ExpireTimeSpan = TimeSpan.FromMinutes(8);
            options.SlidingExpiration = false;
        });
        if (!Configured) return;

        authentication.AddFacebook(options =>
        {
            options.AppId = appId!;
            options.AppSecret = appSecret!;
            options.SignInScheme = External;
            options.CallbackPath = CallbackPath;
            options.AccessDeniedPath = "/account/facebook/cancelled";
            options.CorrelationCookie.SecurePolicy = CookieSecurePolicy.Always;
            options.RemoteAuthenticationTimeout = TimeSpan.FromMinutes(8);
            options.SaveTokens = false;
            // Sign-in only needs the app-scoped user id, name and (when shared) email address.
            options.Scope.Clear();
            options.Scope.Add("email");
            options.Fields.Clear();
            options.Fields.Add("name");
            options.Fields.Add("email");
            options.Events.OnRemoteFailure = context =>
            {
                // A provider error may contain transient credentials. Return a generic local message.
                context.HandleResponse();
                context.Response.Redirect("/account/facebook/unavailable");
                return Task.CompletedTask;
            };
        });
    }

    private static Uri? ReadOrigin(IConfiguration configuration, bool development)
    {
        var value = configuration["Authentication:Facebook:PublicOrigin"];
        if (string.IsNullOrWhiteSpace(value) && development) value = "https://localhost:7443";
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || uri.UserInfo.Length != 0 ||
            uri.PathAndQuery != "/" || uri.Fragment.Length != 0) return null;
        if (uri.Scheme == Uri.UriSchemeHttps) return uri;
        return development && uri.Scheme == Uri.UriSchemeHttp && uri.Host is "127.0.0.1" or "localhost" ? uri : null;
    }
}
