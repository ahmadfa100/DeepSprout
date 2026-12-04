using DeepSprout.Web.Controllers;
using Microsoft.AspNetCore.Authentication.Facebook;
using Microsoft.AspNetCore.Hosting;
using Microsoft.Extensions.Configuration;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;

[assembly: HostingStartup(typeof(FacebookFixtureStartup))]

typeof(AccountController).Assembly.EntryPoint!.Invoke(null, [args]);

// The real Facebook handler runs against a disposable local OAuth provider in the test suite.
public sealed class FacebookFixtureStartup : IHostingStartup
{
    public void Configure(IWebHostBuilder builder)
    {
        builder.ConfigureServices((context, services) =>
        {
            if (!context.HostingEnvironment.IsDevelopment() ||
                !Uri.TryCreate(context.Configuration["FacebookFixture:Origin"], UriKind.Absolute, out var origin) || !origin.IsLoopback)
                throw new InvalidOperationException("The Facebook fixture requires a Development loopback provider.");

            services.PostConfigure<FacebookOptions>(FacebookDefaults.AuthenticationScheme, options =>
            {
                options.AuthorizationEndpoint = new Uri(origin, "/dialog/oauth").AbsoluteUri;
                options.TokenEndpoint = new Uri(origin, "/oauth/access_token").AbsoluteUri;
                options.UserInformationEndpoint = new Uri(origin, "/me").AbsoluteUri;
            });
        });
    }
}
