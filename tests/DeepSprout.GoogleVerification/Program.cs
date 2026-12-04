using DeepSprout.Web.Controllers;
using Microsoft.AspNetCore.Authentication.Google;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

[assembly: HostingStartup(typeof(GoogleFixtureStartup))]

typeof(AccountController).Assembly.EntryPoint!.Invoke(null, [args]);

// The real Google handler runs against a disposable local OAuth provider in the test suite.
public sealed class GoogleFixtureStartup : IHostingStartup
{
    public void Configure(IWebHostBuilder builder)
    {
        builder.ConfigureServices((context, services) =>
        {
            if (!context.HostingEnvironment.IsDevelopment() ||
                !Uri.TryCreate(context.Configuration["GoogleFixture:Origin"], UriKind.Absolute, out var origin) || !origin.IsLoopback)
                throw new InvalidOperationException("The Google fixture requires a Development loopback provider.");

            services.PostConfigure<GoogleOptions>(GoogleDefaults.AuthenticationScheme, options =>
            {
                options.AuthorizationEndpoint = new Uri(origin, "/authorize").AbsoluteUri;
                options.TokenEndpoint = new Uri(origin, "/token").AbsoluteUri;
                options.UserInformationEndpoint = new Uri(origin, "/userinfo").AbsoluteUri;
            });
        });
    }
}
