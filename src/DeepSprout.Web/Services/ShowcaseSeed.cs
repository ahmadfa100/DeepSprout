using System.Data;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.Identity;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

// Development-only showcase data: two Institutions, their staff, 30 students with up to a year of history.
//   dotnet run --project src/DeepSprout.Web -- --seed-showcase          create once, or refresh logins when present
//   dotnet run --project src/DeepSprout.Web -- --seed-showcase --reset  back up, remove every account except the
//                                                                        administrator, and create the showcase again
internal static class ShowcaseSeed
{
    internal const string AdminEmail = "ahmad100.fa100@gmail.com";
    internal const string Marker = "ShowcaseSeeded";

    internal static async Task<int> Run(WebApplication app, string[] args)
    {
        var log = app.Logger;
        if (!app.Environment.IsDevelopment())
        {
            log.LogError("The showcase seed runs only in the Development environment.");
            return 2;
        }
        using var scope = app.Services.CreateScope();
        var services = scope.ServiceProvider;
        var db = services.GetRequiredService<DeepSproutV5DbContext>();
        db.Database.SetCommandTimeout(TimeSpan.FromMinutes(10));
        var allowed = app.Configuration["ShowcaseSeed:Database"] ?? "DeepSprout_Development";
        var database = db.Database.GetDbConnection().Database;
        if (!string.Equals(database, allowed, StringComparison.Ordinal))
        {
            log.LogError("The showcase seed refuses database {Database}; it only runs on {Allowed}.", database, allowed);
            return 2;
        }
        if ((await db.Database.GetPendingMigrationsAsync()).Any())
        {
            log.LogError("Apply the pending V5 migrations before seeding.");
            return 2;
        }
        var password = Environment.GetEnvironmentVariable("DEEPSPROUT_SHOWCASE_PASSWORD") ?? "DeepSprout@2026!";
        var seeder = new ShowcaseSeeder(db, services.GetRequiredService<UserManager<ApplicationUser>>(),
            services.GetRequiredService<PracticeCatalog>(), services.GetRequiredService<AssignmentFiles>(),
            app.Configuration, app.Environment, log, password);

        if (args.Contains("--reset"))
        {
            var backup = await seeder.Backup(database);
            log.LogInformation("Verified backup written to {Backup}.", backup);
            await seeder.Purge();
        }
        var state = await seeder.Seed();
        log.LogInformation("Showcase seed state: {State}.", state);
        return state is "created" or "existing" ? 0 : 1;
    }
}

internal sealed partial class ShowcaseSeeder(DeepSproutV5DbContext db, UserManager<ApplicationUser> users,
    PracticeCatalog catalog, AssignmentFiles files, IConfiguration settings, IWebHostEnvironment environment,
    ILogger log, string password)
{
    private const string Zone = "Asia/Amman";
    private static readonly TimeZoneInfo Amman = TimeZoneInfo.FindSystemTimeZoneById(Zone);
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    // The story is written for the week of 20 December 2026. Later runs move every date by whole weeks,
    // so weekdays stay correct and "past", "today" and "upcoming" keep their meaning.
    private static readonly DateOnly Anchor = new(2026, 12, 20);
    private readonly CancellationToken ct = CancellationToken.None;
    private readonly Random random = new(20261220);
    private readonly Dictionary<string, Person> people = new();
    private readonly List<InstitutionEvidence.StagedFile> stored = [];
    private DateTime now;
    private int shift;
    private long admin;

    private DateOnly Day(int year, int month, int day) => new DateOnly(year, month, day).AddDays(shift);
    private static DateTime At(DateOnly day, int hour, int minute = 0) =>
        TimeZoneInfo.ConvertTimeToUtc(day.ToDateTime(new TimeOnly(hour, minute)), Amman);
    private DateOnly Today => RecoveryPlanRules.Today(now, Zone);
    private Person P(string key) => people[key];

    private async Task<T> Save<T>(T row) where T : class
    {
        db.Add(row);
        await db.SaveChangesAsync(ct);
        return row;
    }

    private void Audit(string kind, long id, long actor, string capacity, string action, string? before, string after,
        DateTime at, object? details = null, string? reason = null) =>
        InitiativeGroupRecords.Audit(db, kind, id, actor, capacity, action, before, after, reason, at, details);

    private void Notify(long person, string kind, long id, string template, DateTime at, bool read, string? status = null)
    {
        db.Add(new Notification
        {
            PublicId = Guid.NewGuid(), RecipientPersonId = person, EventPublicId = Guid.NewGuid(), TemplateCode = template,
            ResourceKind = kind, ResourceId = id, Status = read ? "Read" : "Ready", ReadAtUtc = read ? at.AddHours(3) : null,
            CreatedAtUtc = at, ParamsJson = status is null ? null : JsonSerializer.Serialize(new { status })
        });
    }

    internal async Task<string> Backup(string database)
    {
        var folder = await db.Database.SqlQueryRaw<string>(
            "SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS nvarchar(400)) AS [Value]").SingleAsync(ct);
        var path = Path.Combine(folder, $"{database}_pre_showcase_reset_{DateTime.UtcNow:yyyyMMdd_HHmmss}.bak");
        var name = database.Replace("]", "]]");
        var file = path.Replace("'", "''");
        await db.Database.ExecuteSqlRawAsync($"BACKUP DATABASE [{name}] TO DISK = N'{file}' WITH COPY_ONLY, INIT, CHECKSUM", ct);
        await db.Database.ExecuteSqlRawAsync($"RESTORE VERIFYONLY FROM DISK = N'{file}' WITH CHECKSUM", ct);
        return path;
    }

    internal async Task<string> Seed()
    {
        now = DateTime.SpecifyKind(DateTime.UtcNow, DateTimeKind.Utc);
        now = now.AddTicks(-(now.Ticks % TimeSpan.TicksPerMillisecond));
        shift = (int)Math.Floor((Today.DayNumber - Anchor.DayNumber) / 7.0) * 7;
        var adminUser = await users.FindByEmailAsync(ShowcaseSeed.AdminEmail);
        var adminPerson = adminUser is null ? null : await db.Person.SingleOrDefaultAsync(p =>
            p.Id == adminUser.PersonId && p.Status == "Active" && p.PlatformRole == "Admin", ct);
        if (adminPerson is null)
        {
            log.LogError("The administrator {Email} is missing or inactive.", ShowcaseSeed.AdminEmail);
            return "administratorMissing";
        }
        admin = adminPerson.Id;

        var emails = Accounts.Select(row => users.NormalizeEmail(row.Email)).ToArray();
        var existing = await db.Users.Where(u => emails.Contains(u.NormalizedEmail)).ToListAsync(ct);
        var seeded = await db.AuditEvent.AnyAsync(row => row.ResourceKind == "Showcase" && row.Action == ShowcaseSeed.Marker, ct);
        if (seeded && existing.Count == Accounts.Length)
        {
            await RefreshLogins(existing);
            return "existing";
        }
        if (seeded || existing.Count > 0)
        {
            log.LogError("Some showcase accounts or records already exist. Run with --reset to rebuild them.");
            return "partialData";
        }

        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct);
        try
        {
            await CreateAccounts();
            await SeedInstitutions();
            await SeedPracticeCatalog();
            await SeedHistory();
            await SeedCurrentPrograms();
            await SeedOutdoor();
            await SeedPersonalJourneys();
            await SeedCommunity();
            db.Add(PersonalRecords.Audit(admin, "Showcase", 1, ShowcaseSeed.Marker,
                new { accounts = Accounts.Length, anchor = Anchor, shiftDays = shift }, now));
            await db.SaveChangesAsync(ct);
            foreach (var row in Accounts)
            {
                var user = await users.FindByEmailAsync(row.Email);
                if (user is null || !await users.CheckPasswordAsync(user, password))
                    throw new InvalidOperationException("A showcase login did not pass Identity password verification: " + row.Email);
            }
            await transaction.CommitAsync(ct);
            foreach (var file in stored) file.Committed = true;
            return "created";
        }
        finally
        {
            foreach (var file in stored) file.Dispose();
        }
    }

    private async Task RefreshLogins(List<ApplicationUser> accounts)
    {
        foreach (var user in accounts)
        {
            if (!await users.CheckPasswordAsync(user, password))
            {
                var token = await users.GeneratePasswordResetTokenAsync(user);
                if (!(await users.ResetPasswordAsync(user, token, password)).Succeeded)
                    throw new InvalidOperationException("Could not restore the showcase password for " + user.Email);
            }
            if (await users.IsLockedOutAsync(user)) await users.SetLockoutEndDateAsync(user, null);
            if (user.AccessFailedCount > 0) await users.ResetAccessFailedCountAsync(user);
        }
    }

    private async Task CreateAccounts()
    {
        foreach (var row in Accounts)
        {
            var joined = Day(row.Joined.Year, row.Joined.Month, row.Joined.Day);
            var created = At(joined, 10, random.Next(0, 59));
            var person = await Save(new Person
            {
                PublicId = Guid.NewGuid(), DisplayName = row.Name, NormalizedEmail = row.Email.ToUpperInvariant(), Status = "Active",
                EmailVerifiedAtUtc = created.AddMinutes(4), IndividualEnabledAtUtc = row.Individual ? created.AddMinutes(6) : null,
                CreatedAtUtc = created
            });
            // Identity hashes the password; no plain text is stored.
            var result = await users.CreateAsync(new ApplicationUser
            {
                UserName = row.Email, Email = row.Email, EmailConfirmed = true, PersonId = person.Id
            }, password);
            if (!result.Succeeded)
                throw new InvalidOperationException("Could not create " + row.Email + ": " +
                    string.Join("; ", result.Errors.Select(error => error.Code)));
            db.Add(PersonalRecords.AcceptTerms(person.Id, created));
            people[row.Key] = person;
        }
        await db.SaveChangesAsync(ct);
    }
}
