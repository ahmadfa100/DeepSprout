using System.IdentityModel.Tokens.Jwt;
using System.Net;
using System.Security.Claims;
using System.Threading.RateLimiting;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authentication.JwtBearer;
using Microsoft.AspNetCore.Identity;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.HttpOverrides;
using Microsoft.EntityFrameworkCore;
using Microsoft.IdentityModel.Tokens;

if (args is [InstitutionPdfInspection.WorkerArgument])
{
    Environment.ExitCode = (int)InstitutionPdfInspection.Inspect(Console.OpenStandardInput());
    return;
}

var builder = WebApplication.CreateBuilder(args);
builder.WebHost.ConfigureKestrel(options => options.AddServerHeader = false);
var localProxyHost = builder.Configuration["ReverseProxy:LocalPublicHost"];
if (!string.IsNullOrEmpty(localProxyHost))
{
    if (builder.Environment.IsDevelopment() || Uri.CheckHostName(localProxyHost) != UriHostNameType.Dns ||
        !localProxyHost.Contains('.'))
        throw new InvalidOperationException("A local proxy requires an exact public hostname and a non-Development environment.");
    builder.Services.Configure<ForwardedHeadersOptions>(options =>
    {
        // The agent connects over loopback. Accept a single proxy hop and only its configured hostname.
        options.ForwardedHeaders = ForwardedHeaders.XForwardedFor | ForwardedHeaders.XForwardedProto | ForwardedHeaders.XForwardedHost;
        options.ForwardLimit = 1;
        options.KnownIPNetworks.Clear();
        options.KnownProxies.Clear();
        options.KnownProxies.Add(IPAddress.Loopback);
        options.KnownProxies.Add(IPAddress.IPv6Loopback);
        options.AllowedHosts.Add(localProxyHost);
    });
}
builder.Logging.ClearProviders();
builder.Logging.AddConsole();
// OAuth callbacks contain a short-lived authorization code in the query string.
builder.Logging.AddFilter("Microsoft.AspNetCore.Hosting.Diagnostics", LogLevel.Warning);
builder.Logging.AddFilter("Microsoft.AspNetCore.Authentication.Google", LogLevel.None);
builder.Logging.AddFilter("Microsoft.AspNetCore.Authentication.Facebook", LogLevel.None);

builder.Services.AddControllersWithViews(options => options.Filters.Add(new AutoValidateAntiforgeryTokenAttribute()));
builder.Services.AddAntiforgery(options =>
    options.Cookie.SecurePolicy = builder.Environment.IsDevelopment()
        ? CookieSecurePolicy.None : CookieSecurePolicy.Always);
builder.Services.AddSingleton<PageCatalog>();
builder.Services.AddDataProtection()
    .SetApplicationName("DeepSprout.Web")
    .PersistKeysToFileSystem(new DirectoryInfo(
        builder.Configuration["DataProtection:KeyDirectory"]
        ?? Path.Combine(builder.Environment.ContentRootPath, ".keys")));

// A database connection is opt-in and points at the approved V5 design (DeepSproutV5DbContext).
// Database migrations run separately from site startup.
var connectionString = builder.Configuration.GetConnectionString("DeepSprout");
if (string.IsNullOrWhiteSpace(connectionString))
    throw new InvalidOperationException("Configure ConnectionStrings:DeepSprout for the V5 SQL Server database.");
builder.Services.AddDbContext<DeepSproutV5DbContext>(options => options.UseSqlServer(connectionString));
builder.Services.AddSingleton(TimeProvider.System);
builder.Services.AddMemoryCache();
builder.Services.AddSingleton<VerificationEmail>();
builder.Services.AddSingleton<AssignmentFiles>();
builder.Services.AddSingleton<InstitutionEvidence>();
builder.Services.AddSingleton<InstitutionCovers>();
builder.Services.AddSingleton<InstitutionDocumentDrafts>();
builder.Services.AddSingleton<InstitutionEvidenceRecovery>();
builder.Services.AddHostedService(services => services.GetRequiredService<InstitutionEvidenceRecovery>());
builder.Services.AddSingleton<ShieldExtensionPackage>();
// Stripe Sandbox subscriptions (Phase 9). Refuses live keys; missing keys show an honest "unavailable" state.
builder.Services.AddSingleton<StripeBilling>();
// JoPACC/CliQ Sandbox payments (Sandbox host only) and plan entitlements. Subscriptions:EnforcementEnabled
// (appsettings, default false) switches commercial limits on; see docs/implementation/subscriptions-and-entitlements.md.
builder.Services.AddHttpClient<JoPaccClient>();
builder.Services.AddScoped<JoPaccPayments>();
builder.Services.AddScoped<Entitlements>();
builder.Services.AddRateLimiter(options =>
{
    options.RejectionStatusCode = StatusCodes.Status429TooManyRequests;
    options.AddPolicy("verification-email", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value ?? "anonymous",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 3, Window = TimeSpan.FromHours(1) }));
    options.AddPolicy("verification-confirm", context => RateLimitPartition.GetFixedWindowLimiter(
        context.Connection.RemoteIpAddress?.ToString() ?? "unknown",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 20, Window = TimeSpan.FromMinutes(10) }));
    // Six-digit codes allow only a few guesses per account before the code expires.
    options.AddPolicy("verification-code", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value ?? "anonymous",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 5, Window = TimeSpan.FromMinutes(15) }));
    // Starting Checkout calls Stripe; a person gets a few attempts per ten minutes.
    options.AddPolicy("billing-checkout", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value ?? "anonymous",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 10, Window = TimeSpan.FromMinutes(10) }));
    // Each JoPACC status check calls the Sandbox; the payment page polls gently and the person can press "Check again".
    options.AddPolicy("billing-verify", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value ?? "anonymous",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 30, Window = TimeSpan.FromMinutes(10) }));
    // Azm calls the local model; one person gets a generous but bounded number of turns.
    options.AddPolicy("azm", context => RateLimitPartition.GetFixedWindowLimiter(
        context.User.FindFirst(JwtRegisteredClaimNames.Sub)?.Value ?? "anonymous",
        _ => new FixedWindowRateLimiterOptions { PermitLimit = 60, Window = TimeSpan.FromMinutes(10) }));
    options.OnRejected = async (context, ct) =>
    {
        if (context.HttpContext.Request.Path.StartsWithSegments("/api/azm"))
        {
            context.HttpContext.Response.ContentType = "text/plain; charset=utf-8";
            await context.HttpContext.Response.WriteAsync("Azm needs a short pause. Please try again in a few minutes.", ct);
            return;
        }
        context.HttpContext.Response.ContentType = "text/html; charset=utf-8";
        if (context.HttpContext.Request.Path.StartsWithSegments("/billing"))
        {
            await context.HttpContext.Response.WriteAsync("<!doctype html><meta name=viewport content=\"width=device-width\">" +
                "<title>Please wait — DeepSprout</title><body style=\"font:16px/1.5 system-ui;max-width:420px;margin:15vh auto;padding:0 20px;color:#173c33\">" +
                "<h1 style=\"font-size:24px\">Too many checkout attempts.</h1><p>Nothing was charged. Please try again in a few minutes.</p>" +
                "<p><a href=\"/pricing\" style=\"color:#123f34\">Return to Premium</a></p></body>", ct);
            return;
        }
        await context.HttpContext.Response.WriteAsync("<!doctype html><meta name=viewport content=\"width=device-width\">" +
            "<title>Please wait — DeepSprout</title><body style=\"font:16px/1.5 system-ui;max-width:420px;margin:15vh auto;padding:0 20px;color:#173c33\">" +
            "<h1 style=\"font-size:24px\">Too many email verification attempts.</h1><p>Please try again later.</p>" +
            "<p><a href=\"/account/verify-email\" style=\"color:#123f34\">Return to email verification</a></p></body>", ct);
    };
});
builder.Services.AddHttpClient<GeminiGuidanceService>(client =>
    {
        client.Timeout = TimeSpan.FromSeconds(8);
        client.MaxResponseContentBufferSize = 32768;
    })
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    .RemoveAllLoggers();
// Azm: the local AI guide (Ollama and a local audio service, both on 127.0.0.1).
// See docs/implementation/azm-ai-integration.md.
var azm = AzmSettings.Read(builder.Configuration);
builder.Services.AddSingleton(azm);
builder.Services.AddHttpClient<OllamaClient>(client => client.Timeout = TimeSpan.FromSeconds(azm.ChatTimeoutSeconds + 15))
    .RemoveAllLoggers();
builder.Services.AddHttpClient<AzmAudioClient>(client => client.Timeout = TimeSpan.FromSeconds(60)).RemoveAllLoggers();
builder.Services.AddScoped<AzmTools>();
builder.Services.AddScoped<AzmAgent>();
if (azm.Enabled && azm.RemindersEnabled) builder.Services.AddHostedService<AzmReminderWorker>();
// Azm notices by email (SMTP), queued next to each notice in ops.OutboxMessage; see Services/AzmEmail.cs.
if (azm.Enabled && azm.RemindersEnabled) builder.Services.AddHostedService<AzmEmailWorker>();
// Web Push: the push service URL is the only outside address, allow-listed in AzmPush; no redirects or cookies.
builder.Services.AddHttpClient<AzmPush>(client => client.Timeout = TimeSpan.FromSeconds(15))
    .ConfigurePrimaryHttpMessageHandler(() => new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false })
    .RemoveAllLoggers();
builder.Services.AddHostedService<AzmPushWorker>();
builder.Services.AddScoped<OutdoorActivityBookings>();
builder.Services.AddHostedService<OutdoorActivityOfferWorker>();
builder.Services.AddHostedService<InitiativeOfferWorker>();
if (builder.Configuration.GetValue("WorkflowNotifications:Enabled", true))
    builder.Services.AddHostedService<WorkflowNotificationWorker>();
builder.Services.AddScoped<AttendanceQrService>();
builder.Services.AddScoped<JwtTokenService>();
builder.Services.AddScoped<EnrollmentEmail>();
builder.Services.AddScoped<PracticeCatalog>();
builder.Services.AddScoped<AdminReportQueries>();
builder.Services.AddIdentityCore<ApplicationUser>(options =>
    {
        options.User.RequireUniqueEmail = true;
        options.Password.RequiredLength = 12;
        options.Password.RequireDigit = true;
        options.Password.RequireLowercase = true;
        options.Password.RequireUppercase = true;
        options.Password.RequireNonAlphanumeric = false;
        options.Lockout.DefaultLockoutTimeSpan = TimeSpan.FromMinutes(15);
        options.Lockout.MaxFailedAccessAttempts = 5;
        options.Lockout.AllowedForNewUsers = true;
    })
    .AddRoles<IdentityRole<long>>()
    .AddEntityFrameworkStores<DeepSproutV5DbContext>()
    .AddDefaultTokenProviders();
builder.Services.Configure<DataProtectionTokenProviderOptions>(options =>
{
    var seconds = builder.Configuration.GetValue("EmailVerification:TokenLifetimeSeconds", 86400);
    options.TokenLifespan = TimeSpan.FromSeconds(Math.Clamp(seconds, 1, 86400));
});

var issuer = builder.Configuration["Jwt:Issuer"];
var audience = builder.Configuration["Jwt:Audience"];
if (string.IsNullOrWhiteSpace(issuer) || string.IsNullOrWhiteSpace(audience))
    throw new InvalidOperationException("Configure Jwt:Issuer and Jwt:Audience.");
var signingKey = JwtTokenService.SigningKey(builder.Configuration);
var authCookieName = builder.Environment.IsDevelopment() ? "DeepSproutAuth" : "__Host-DeepSproutAuth";
var google = new GoogleSignIn(builder.Configuration, builder.Environment);
builder.Services.AddSingleton(google);
var facebook = new FacebookSignIn(builder.Configuration, builder.Environment);
builder.Services.AddSingleton(facebook);
var authentication = builder.Services.AddAuthentication(JwtBearerDefaults.AuthenticationScheme)
    .AddJwtBearer(options =>
    {
        options.MapInboundClaims = false;
        options.TokenValidationParameters = new TokenValidationParameters
        {
            ValidateIssuer = true, ValidIssuer = issuer,
            ValidateAudience = true, ValidAudience = audience,
            ValidateIssuerSigningKey = true, IssuerSigningKey = signingKey,
            ValidateLifetime = true, ClockSkew = TimeSpan.FromSeconds(30),
            NameClaimType = JwtRegisteredClaimNames.Sub
        };
        options.Events = new JwtBearerEvents
        {
            OnMessageReceived = context =>
            {
                if (context.Request.Cookies.TryGetValue(authCookieName, out var token))
                    context.Token = token;
                return Task.CompletedTask;
            },
            OnTokenValidated = async context =>
            {
                var id = context.Principal?.FindFirstValue(JwtRegisteredClaimNames.Sub);
                var stamp = context.Principal?.FindFirstValue("security_stamp");
                if (!long.TryParse(id, out var userId) || string.IsNullOrEmpty(stamp))
                {
                    context.Fail("Invalid account.");
                    return;
                }
                var users = context.HttpContext.RequestServices.GetRequiredService<UserManager<ApplicationUser>>();
                var db = context.HttpContext.RequestServices.GetRequiredService<DeepSproutV5DbContext>();
                var user = await users.FindByIdAsync(userId.ToString());
                if (!builder.Environment.IsDevelopment() && GraduationDemoSeed.IsDemoEmail(user?.Email))
                {
                    context.Fail("Invalid account.");
                    return;
                }
                var person = user is null || user.SecurityStamp != stamp ? null : await db.Set<DeepSprout.Domain.V5.Person>()
                    .AsNoTracking().SingleOrDefaultAsync(row => row.Id == user.PersonId && row.Status == "Active");
                if (person is null)
                {
                    context.Fail("Account is no longer active.");
                    return;
                }
                // The flag comes from SQL on each request, so upgrade works in the current session.
                var identity = (ClaimsIdentity)context.Principal!.Identity!;
                foreach (var claim in identity.FindAll(PersonalRecords.IndividualClaim).ToArray()) identity.RemoveClaim(claim);
                if (person.IndividualEnabledAtUtc != null) identity.AddClaim(new Claim(PersonalRecords.IndividualClaim, "true"));
            },
            OnChallenge = context =>
            {
                context.HandleResponse();
                if (context.Request.Path == "/account/session")
                {
                    context.Response.Headers.CacheControl = "no-store";
                    context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                    return Task.CompletedTask;
                }
                if (context.Request.Path.StartsWithSegments("/api"))
                {
                    context.Response.StatusCode = StatusCodes.Status401Unauthorized;
                    return Task.CompletedTask;
                }
                context.Response.Redirect("/login?returnUrl=" +
                    Uri.EscapeDataString(context.Request.PathBase + context.Request.Path + context.Request.QueryString));
                return Task.CompletedTask;
            }
        };
    });
google.AddTo(authentication);
facebook.AddTo(authentication);
builder.Services.AddAuthorization(options => options.AddPolicy(PersonalRecords.IndividualPolicy,
    policy => policy.RequireAuthenticatedUser().RequireClaim(PersonalRecords.IndividualClaim, "true")));

var app = builder.Build();
// Development-only showcase data: dotnet run --project src/DeepSprout.Web -- --seed-showcase [--reset]
if (args.Contains("--seed-showcase"))
{
    Environment.ExitCode = await ShowcaseSeed.Run(app, args);
    return;
}
await GraduationDemoSeed.ConfigureDevelopment(app);
var pages = app.Services.GetRequiredService<PageCatalog>();

if (!string.IsNullOrEmpty(localProxyHost)) app.UseForwardedHeaders();
if (!app.Environment.IsDevelopment())
{
    app.UseHsts();
    app.UseHttpsRedirection();
}
// Defense-in-depth headers for every response. Actions that set a stricter value (for example private
// document downloads) keep their own header.
app.Use(async (context, next) =>
{
    context.Response.OnStarting(() =>
    {
        var headers = context.Response.Headers;
        if (!headers.ContainsKey("X-Content-Type-Options")) headers["X-Content-Type-Options"] = "nosniff";
        if (!headers.ContainsKey("X-Frame-Options")) headers["X-Frame-Options"] = "SAMEORIGIN";
        if (!headers.ContainsKey("Content-Security-Policy")) headers["Content-Security-Policy"] = "frame-ancestors 'self'";
        if (!headers.ContainsKey("Referrer-Policy")) headers["Referrer-Policy"] = "strict-origin-when-cross-origin";
        return Task.CompletedTask;
    });
    await next();
});
// The practice catalog file is read by the server for scoring. Browsers receive a copy without answer keys,
// explanations or sources; the attempt API reveals each answer only after that question is answered.
var publicPractices = PracticeCatalog.PublicCatalogJson();
app.Use(async (context, next) =>
{
    if ((HttpMethods.IsGet(context.Request.Method) || HttpMethods.IsHead(context.Request.Method)) &&
        context.Request.Path.Equals("/src/data/practices.json", StringComparison.OrdinalIgnoreCase))
    {
        context.Response.ContentType = "application/json; charset=utf-8";
        context.Response.Headers.CacheControl = "no-cache";
        if (HttpMethods.IsGet(context.Request.Method)) await context.Response.WriteAsync(publicPractices);
        return;
    }
    await next();
});
app.UseWhen(context => !context.Request.Path.StartsWithSegments("/api") &&
    context.Request.Path != "/account/session" &&
    !context.Request.Path.StartsWithSegments("/account/verify-email") &&
    !context.Request.Path.StartsWithSegments("/account/confirm-email") &&
    !context.Request.Path.Equals("/admin", StringComparison.OrdinalIgnoreCase) &&
    !context.Request.Path.StartsWithSegments("/workspaces/admin", StringComparison.OrdinalIgnoreCase) &&
    !(context.Request.Path.Equals("/workspaces", StringComparison.OrdinalIgnoreCase) &&
        context.Request.Query["community"] == "live"),
    branch => branch.UseStatusCodePagesWithReExecute("/not-found"));
if (app.Environment.IsDevelopment())
{
    app.Use(async (context, next) =>
    {
        if (context.Request.Path.StartsWithSegments("/workspaces", StringComparison.OrdinalIgnoreCase))
        {
            // Clear only the HTTP cache for this local demo origin. An older
            // unversioned module graph may otherwise survive a rebuilt view.
            // Browser localStorage and the demo's migration backups stay intact.
            context.Response.Headers["Clear-Site-Data"] = "\"cache\"";
        }
        await next();
    });
}   

// Rive animation files (the approved Azm rig, assets/hero-v2/bimo.riv) are not a type ASP.NET knows by default.
var staticTypes = new Microsoft.AspNetCore.StaticFiles.FileExtensionContentTypeProvider();
staticTypes.Mappings[".riv"] = "application/octet-stream";
app.UseStaticFiles(new StaticFileOptions
{
    ContentTypeProvider = staticTypes,
    OnPrepareResponse = context =>
    {
        if (app.Environment.IsDevelopment())
        {
            context.Context.Response.Headers.CacheControl = "no-store, max-age=0";
            context.Context.Response.Headers.Pragma = "no-cache";
        }
        else if (context.File.Name.EndsWith(".js", StringComparison.OrdinalIgnoreCase)
            || context.File.Name.EndsWith(".mjs", StringComparison.OrdinalIgnoreCase)
            || context.File.Name.EndsWith(".css", StringComparison.OrdinalIgnoreCase)
            || context.File.Name.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
        {
            context.Context.Response.Headers.CacheControl = "no-cache";
        }
    }
});

app.UseRouting();
app.Use(async (context, next) =>
{
    var callback = context.Request.Path == GoogleSignIn.CallbackPath;
    var facebookCallback = context.Request.Path == FacebookSignIn.CallbackPath;
    if (callback || facebookCallback || context.Request.Path.StartsWithSegments("/account/google") ||
        context.Request.Path.StartsWithSegments("/account/facebook"))
    {
        context.Response.Headers.CacheControl = "no-store";
        context.Response.Headers["Referrer-Policy"] = "no-referrer";
        if ((callback && !google.CanStart(context.Request)) || (facebookCallback && !facebook.CanStart(context.Request)))
        {
            context.Response.StatusCode = StatusCodes.Status404NotFound;
            return;
        }
    }
    await next();
});
app.UseAuthentication();
app.UseRateLimiter();
app.UseAuthorization();
// Static files contain assets only. Page URLs resolve to MVC endpoints.
#pragma warning disable ASP0014
app.UseEndpoints(endpoints =>
{
    endpoints.MapControllers();
    endpoints.MapControllerRoute("account-login", "login", new { controller = "Account", action = "Login" });
    endpoints.MapControllerRoute("account-register", "register", new { controller = "Account", action = "Register" });
    endpoints.MapControllerRoute("account-logout", "account/logout", new { controller = "Account", action = "Logout" });
    endpoints.MapControllerRoute("account-session", "account/session", new { controller = "Account", action = "Session" });
    endpoints.MapControllerRoute("account-profile", "account/profile", new { controller = "Account", action = "Profile" });
    endpoints.MapControllerRoute("pricing", "pricing", new { controller = "Billing", action = "Pricing" });
    // Partner workspace pages: /workspaces/{area}/{page}/... all open the one workspace view, whose router draws the page.
    endpoints.MapControllerRoute("workspace-page", "workspaces/{**path}",
        new { controller = "Pages", action = "Show", page = "workspaces" });

    foreach (var route in pages.Routes)
    {
        var path = route.Path;
        if (path is not ("login" or "register" or "pricing"))
        {
            var protectedPage = path.StartsWith("member/", StringComparison.Ordinal) || path == "garden";
            endpoints.MapControllerRoute(path.Length == 0 ? "home" : $"page-{path}", path,
                new { controller = "Pages", action = protectedPage ? "ShowProtected" : "Show", page = path });
        }

        foreach (var alias in route.Aliases ?? [])
        {
            // Old login and registration forms can still submit to their saved action URLs.
            var methods = path is "login" or "register" ? new[] { "GET", "HEAD", "POST" } : new[] { "GET", "HEAD" };
            endpoints.MapMethods("/" + alias, methods, (HttpContext context) =>
                Results.LocalRedirect(context.Request.PathBase + "/" + path + context.Request.QueryString,
                    permanent: true, preserveMethod: HttpMethods.IsPost(context.Request.Method)));
        }
    }
});
#pragma warning restore ASP0014

// ES module imports and stylesheet @imports cannot carry a version query, so a
// browser must never mix files from two builds. Development never stores them;
// every other environment revalidates them (ETag, 304 when unchanged), because
// starting the built DeepSprout.Web.exe directly runs as Production.
WarnAboutStaleViews(app);

app.Run();

// Razor views are compiled into this assembly; wwwroot is served live. When a
// view in the source tree is newer than the running build, the pages it hosts
// may load newer scripts with an older page shell. Say so at startup.
static void WarnAboutStaleViews(WebApplication app)
{
    var views = Path.Combine(app.Environment.ContentRootPath, "Views");
    var assembly = typeof(Program).Assembly.Location;
    if (!Directory.Exists(views) || string.IsNullOrEmpty(assembly) || !File.Exists(assembly)) return;
    var built = File.GetLastWriteTimeUtc(assembly);
    var newer = Directory.EnumerateFiles(views, "*.cshtml", SearchOption.AllDirectories)
        .Where(file => File.GetLastWriteTimeUtc(file) > built)
        .Select(file => Path.GetRelativePath(views, file))
        .ToList();
    if (newer.Count > 0)
    {
        app.Logger.LogWarning(
            "Razor views changed after this build and are not being served: {Views}. Rebuild and restart (dotnet run --project src/DeepSprout.Web).",
            string.Join(", ", newer));
    }
}

public partial class Program;
