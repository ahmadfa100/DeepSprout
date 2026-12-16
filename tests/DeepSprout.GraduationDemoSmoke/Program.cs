using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;
using Microsoft.Extensions.DependencyInjection;

if (args.Length != 1 || args[0] is not ("prepare" or "verify" or "unseeded" or "snapshot"))
    throw new ArgumentException("Expected prepare, verify, unseeded or snapshot");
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
else if (args[0] == "unseeded")
{
    if (await db.Organization.AnyAsync() || await db.Users.CountAsync() != 1)
        throw new InvalidOperationException("The disposable database should still contain only the original admin.");
    Console.WriteLine("PASS: Production did not create demo data.");
}
else if (args[0] == "snapshot")
{
    // Hash persisted fixture identities, progress and the synthetic administrator's credentials
    // so the restart test can compare values without recording the credentials themselves.
    var snapshot = System.Text.Json.JsonSerializer.SerializeToUtf8Bytes(new
    {
        accounts = await db.Users.OrderBy(row => row.Id).Select(row => new { row.Id, row.PasswordHash, row.SecurityStamp }).ToArrayAsync(),
        groups = await db.OperationalGroup.OrderBy(row => row.Id).Select(row => row.PublicId).ToArrayAsync(),
        applications = await db.InitiativeApplication.OrderBy(row => row.Id).Select(row => row.PublicId).ToArrayAsync(),
        recipients = await db.AssignmentRecipient.OrderBy(row => row.Id).Select(row => new { row.Id, row.Status, row.LastAttemptNo }).ToArrayAsync(),
        attempts = await db.SubmissionAttempt.OrderBy(row => row.Id).Select(row => new { row.Id, row.SubmittedAtUtc }).ToArrayAsync(),
        sessions = await db.Session.OrderBy(row => row.Id).Select(row => new { row.PublicId, row.StartsAtUtc }).ToArrayAsync(),
        reports = await db.OperationalReport.OrderBy(row => row.Id).Select(row => row.PublicId).ToArrayAsync()
    });
    Console.WriteLine(Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(snapshot)));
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
        recipients = await (from recipient in db.AssignmentRecipient
                            join assignment in db.Set<Assignment>() on recipient.AssignmentId equals assignment.Id
                            where assignment.Status == "Published" select recipient.Id).CountAsync(),
        gardenAttempts = await db.Set<PracticeAttempt>().CountAsync(row => row.Source == "Assignment" && row.Valid == true),
        sessions = await db.Session.CountAsync(),
        reports = await db.OperationalReport.CountAsync(),
        profiles = await db.IndividualProfile.CountAsync(),
        registrations = await db.SessionRegistration.CountAsync(row => row.Status == "Confirmed"),
        completions = await (from completion in db.Set<Completion>()
                             join application in db.InitiativeApplication on completion.ApplicationId equals (long?)application.Id
                             join initiative in db.Initiative on application.InitiativeId equals initiative.Id
                             where completion.Kind == "Initiative" && completion.Status == "Completed"
                                 && application.Status == "Completed" && initiative.Status == "Completed"
                                 && completion.PersonId == application.PersonId && completion.EvaluatedAtUtc == application.EndedAtUtc
                             select completion.Id).CountAsync();
    if (groups != 2 || memberships != 20 || applications != 26 || recipients != 60
        || sessions != 3 || reports != 3 || profiles != 20 || registrations != 60 || completions != 6 || gardenAttempts != 6)
        throw new InvalidOperationException($"Unexpected seeded counts: groups={groups}, members={memberships}, applications={applications}, recipients={recipients}, sessions={sessions}, reports={reports}, profiles={profiles}, registrations={registrations}, completions={completions}, gardenAttempts={gardenAttempts}.");
    var admin = await users.FindByEmailAsync("ahmad100.fa100@gmail.com");
    if (admin is null || !await db.Person.AnyAsync(p => p.Id == admin.PersonId && p.PlatformRole == "Admin") ||
        !await users.CheckPasswordAsync(admin, "AdminSmokePass@2026"))
        throw new InvalidOperationException("The original smoke administrator cannot authenticate as Admin.");
    Console.WriteLine("PASS: 24 Identity logins, 2 groups, 20 memberships, 26 applications, 6 linked completions, 60 recipients, 3 sessions, 60 registrations, 3 reports, 20 profiles, original admin login.");
}
