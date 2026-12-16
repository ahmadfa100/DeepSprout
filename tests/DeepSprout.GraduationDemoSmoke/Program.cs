using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

if (args.Length != 1 || args[0] is not ("prepare" or "verify"))
    throw new ArgumentException("Expected prepare or verify");
var connection = Environment.GetEnvironmentVariable("DEEPSPROUT_V5_CONNECTION")
    ?? throw new InvalidOperationException("Set DEEPSPROUT_V5_CONNECTION to a disposable SQL Server test database.");
// Intentionally refuse any DB that is not the GitHub Actions smoke fixture.
if (!new Microsoft.Data.SqlClient.SqlConnectionStringBuilder(connection).InitialCatalog
    .Equals("DeepSprout_GraduationSmoke", StringComparison.OrdinalIgnoreCase))
    throw new InvalidOperationException("This smoke harness only runs on DeepSprout_GraduationSmoke.");

var services = new ServiceCollection();
services.AddLogging();
services.AddDataProtection();
services.AddDbContext<DeepSproutV5DbContext>(o => o.UseSqlServer(connection));
services.AddIdentityCore<ApplicationUser>(options =>
{
    options.User.RequireUniqueEmail = true;
    options.Password.RequiredLength = 12;
    options.Password.RequireDigit = true;
    options.Password.RequireLowercase = true;
    options.Password.RequireUppercase = true;
    options.Password.RequireNonAlphanumeric = false;
})
.AddRoles<IdentityRole<long>>()
.AddEntityFrameworkStores<DeepSproutV5DbContext>()
.AddDefaultTokenProviders();
using var provider = services.BuildServiceProvider();
using var scope = provider.CreateScope();
var db = scope.ServiceProvider.GetRequiredService<DeepSproutV5DbContext>();
var users = scope.ServiceProvider.GetRequiredService<UserManager<ApplicationUser>>();

if (args[0] == "prepare")
{
    await db.Database.MigrateAsync();
    var email = "ahmad100.fa100@gmail.com";
    if (await users.FindByEmailAsync(email) is null)
    {
        var admin = new Person
        {
            PublicId = Guid.NewGuid(), DisplayName = "Existing Admin (Smoke)", NormalizedEmail = email.ToUpperInvariant(),
            EmailVerifiedAtUtc = DateTime.UtcNow, Status = "Active", PlatformRole = "Admin", CreatedAtUtc = DateTime.UtcNow
        };
        db.Person.Add(admin);
        await db.SaveChangesAsync();
        var result = await users.CreateAsync(new ApplicationUser
        {
            PersonId = admin.Id, UserName = email, Email = email, EmailConfirmed = true
        }, "AdminSmokePass@2026");
        if (!result.Succeeded) throw new InvalidOperationException(string.Join(";", result.Errors.Select(e => e.Code)));
    }
    Console.WriteLine("Disposable V5 migration and admin prepared.");
}
else
{
    var keys = new[] { "institution", "supervisor", "coach01", "coach02" }
        .Concat(Enumerable.Range(1, 20).Select(i => $"student{i:00}")).ToArray();
    foreach (var key in keys)
    {
        var email = key + "@deepsprout-demo.test";
        var user = await users.FindByEmailAsync(email)
            ?? throw new InvalidOperationException("Missing demo login: " + email);
        if (!await users.CheckPasswordAsync(user, "DeepSprout@Demo2026"))
            throw new InvalidOperationException("Incorrect Identity password: " + email);
        if (await users.IsLockedOutAsync(user)) throw new InvalidOperationException("Account is locked: " + email);
    }
    int groups = await db.OperationalGroup.CountAsync(),
        memberships = await db.GroupMembership.CountAsync(m => m.Status == "Active"),
        applications = await db.InitiativeApplication.CountAsync(),
        recipients = await db.AssignmentRecipient.CountAsync(),
        sessions = await db.Session.CountAsync(),
        reports = await db.OperationalReport.CountAsync(),
        profiles = await db.IndividualProfile.CountAsync();
    if (groups != 2 || memberships != 20 || applications != 26 || recipients != 60
        || sessions != 3 || reports != 3 || profiles != 20)
        throw new InvalidOperationException($"Unexpected seeded counts: groups={groups}, members={memberships}, applications={applications}, recipients={recipients}, sessions={sessions}, reports={reports}, profiles={profiles}.");
    var admin = await users.FindByEmailAsync("ahmad100.fa100@gmail.com");
    if (admin is null || !await db.Person.AnyAsync(p => p.Id == admin.PersonId && p.PlatformRole == "Admin"))
        throw new InvalidOperationException("Admin role was lost.");
    Console.WriteLine("PASS: 24 Identity logins, 2 groups, 20 memberships, 26 applications, 60 recipients, 3 sessions, 3 reports, 20 profiles, admin unchanged.");
}
