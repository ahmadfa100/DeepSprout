using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

public sealed class InstitutionEvidenceRecovery(IServiceScopeFactory scopes, InstitutionEvidence evidence,
    TimeProvider clock, ILogger<InstitutionEvidenceRecovery> logger) : BackgroundService
{
    protected override async Task ExecuteAsync(CancellationToken stoppingToken)
    {
        long lastFile = 0;
        using var timer = new PeriodicTimer(TimeSpan.FromSeconds(30), clock);
        do
        {
            if (!evidence.ScannerConfigured) continue;
            try
            {
                await using var scope = scopes.CreateAsyncScope();
                var db = scope.ServiceProvider.GetRequiredService<DeepSproutV5DbContext>();
                var pending = await (from row in db.Set<VerificationCase>().AsNoTracking()
                    join file in db.SecureFile.AsNoTracking() on row.EvidenceFileId equals file.Id
                    where row.Kind == "Institution" && (row.Status == "Submitted" || row.Status == "MoreInfo") &&
                        file.Purpose == InstitutionEvidence.Purpose && file.OwnerPersonId == row.ApplicantPersonId &&
                        file.Status == "Quarantined" && file.DeletedAtUtc == null && file.Id > lastFile
                    orderby file.Id
                    select new { row.Id, File = file }).Take(4).ToListAsync(stoppingToken);

                if (pending.Count == 0) lastFile = 0;
                foreach (var item in pending)
                {
                    var result = await Screen(db, item.Id, item.File, stoppingToken);
                    lastFile = item.File.Id;
                    if (result == InstitutionEvidence.Screening.Unavailable) break;
                }
            }
            catch (OperationCanceledException) when (stoppingToken.IsCancellationRequested) { break; }
            catch (Exception ex)
            {
                logger.LogWarning("Institution evidence recovery could not complete: {Category}.", ex.GetType().Name);
            }
        } while (await timer.WaitForNextTickAsync(stoppingToken));
    }

    internal async Task<InstitutionEvidence.Screening> Screen(DeepSproutV5DbContext db, long caseId, SecureFile file,
        CancellationToken ct)
    {
        if (file.OwnerPersonId is not long owner) return InstitutionEvidence.Screening.Missing;
        var result = await evidence.Rescan(file, owner, ct);
        if (result != InstitutionEvidence.Screening.Clean)
        {
            if (result is InstitutionEvidence.Screening.Missing or InstitutionEvidence.Screening.Rejected)
                logger.LogWarning("Institution evidence file {FileId} remains quarantined after recovery: {Category}.", file.Id, result);
            return result;
        }

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await LockApplications(db, ct);
        var row = await db.Set<VerificationCase>().AsNoTracking().SingleOrDefaultAsync(row =>
            row.Id == caseId && row.Kind == "Institution" && row.ApplicantPersonId == file.OwnerPersonId &&
            row.EvidenceFileId == file.Id, ct);
        if (row is null) return InstitutionEvidence.Screening.Missing;
        var updated = await db.SecureFile.Where(current => current.Id == file.Id &&
            current.Status == "Quarantined" && current.OwnerPersonId == row.ApplicantPersonId &&
            current.Purpose == InstitutionEvidence.Purpose && current.ObjectKey == file.ObjectKey &&
            current.Bytes == file.Bytes && current.DeletedAtUtc == null)
            .ExecuteUpdateAsync(update => update.SetProperty(current => current.Status, "Available"), ct);
        if (updated == 0)
            return await db.SecureFile.AnyAsync(current => current.Id == file.Id && current.Status == "Available", ct)
                ? InstitutionEvidence.Screening.Clean : InstitutionEvidence.Screening.Missing;

        var now = PersonalRecords.Now(clock);
        db.Add(new AuditEvent
        {
            ActorCapacity = "System", ResourceKind = "org.VerificationCase", ResourceId = row.Id,
            Action = "Document screened", Reason = "The verification document passed security screening.",
            BeforeStatus = row.Status, AfterStatus = row.Status, AtUtc = now, CreatedAtUtc = now
        });
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        logger.LogInformation("Institution evidence file {FileId} recovered after a clean scan.", file.Id);
        return InstitutionEvidence.Screening.Clean;
    }

    internal static Task<int> LockApplications(DeepSproutV5DbContext db, CancellationToken ct) => db.Database.ExecuteSqlRawAsync(
        "DECLARE @result int; EXEC @result = sys.sp_getapplock @Resource = N'DeepSprout.InstitutionVerification', " +
        "@LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 10000; " +
        "IF @result < 0 THROW 51000, 'Institution verification is busy.', 1;", ct);
}
