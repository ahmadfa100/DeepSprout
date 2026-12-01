using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static class AdminAudit
{
    internal const string Account = "iam.Person";
    internal const string Institution = "org.VerificationCase";
    internal const string Initiative = "institution.Initiative";
    internal const string Activity = "provider.Experience";
    internal const string ReportExport = "admin.ReportExport";

    internal static readonly string[] Resources = [Account, Institution, Initiative, Activity, "community.Post", "community.Comment", ReportExport];
    internal static readonly string[] AccessActions = ["SuspendAccount", "RestoreAccount", "RevokeSessions"];

    internal static Task<Person?> LockActor(DeepSproutV5DbContext db, long actor, CancellationToken ct) =>
        db.Set<Person>().FromSqlInterpolated($"SELECT * FROM [iam].[Person] WITH (UPDLOCK) WHERE [Id] = {actor}")
            .SingleOrDefaultAsync(person => person.Status == "Active" && person.PlatformRole == "Admin", ct);

    internal static IQueryable<AuditEvent> AccessHistory(DeepSproutV5DbContext db) =>
        db.Set<AuditEvent>().AsNoTracking().Where(row => row.ResourceKind == Account &&
            row.ActorCapacity == "Admin" && AccessActions.Contains(row.Action));

    internal static Task<long> AccessVersion(DeepSproutV5DbContext db, long personId, CancellationToken ct) =>
        AccessHistory(db).Where(row => row.ResourceId == personId).OrderByDescending(row => row.Id).Select(row => row.Id).FirstOrDefaultAsync(ct);

    internal sealed record Entry(long Id, string ResourceKind, long ResourceId, string Action, string? BeforeStatus,
        string? AfterStatus, string? Reason, string? Actor, DateTime AtUtc);

    internal static IQueryable<Entry> Read(DeepSproutV5DbContext db, IQueryable<AuditEvent> events) =>
        from row in events
        join actor in db.Set<Person>().AsNoTracking() on row.ActorPersonId equals (long?)actor.Id into actors
        from actor in actors.DefaultIfEmpty()
        orderby row.Id descending
        select new Entry(row.Id, row.ResourceKind, row.ResourceId, row.Action, row.BeforeStatus, row.AfterStatus, row.Reason,
            actor == null ? null : actor.DisplayName, DateTime.SpecifyKind(row.AtUtc, DateTimeKind.Utc));
}
