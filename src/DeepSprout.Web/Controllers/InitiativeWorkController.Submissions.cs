using System.ComponentModel.DataAnnotations;
using System.Data;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Storage;
using static DeepSprout.Web.Services.InitiativeWork;

namespace DeepSprout.Web.Controllers;

public sealed partial class InitiativeWorkController
{
    public sealed record UploadInput(int ExpectedAttemptNo, int RevisionNo, [MaxLength(12000)] string? Body,
        [Required, MaxLength(16)] string Method);
    public sealed record ReceiptInput([Range(1, int.MaxValue)] int AttemptNo, [MaxLength(800)] string? Notes);

    [HttpPost("mine/{initiativeId:guid}/{id:guid}/attachments")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(AssignmentFiles.RequestLimit)]
    public Task<IActionResult> Upload(Guid initiativeId, Guid id, [FromForm] UploadInput input,
        [FromForm] List<IFormFile> attachments, CancellationToken ct) =>
        SaveWork(initiativeId, id, "submit", new WorkInput(input.ExpectedAttemptNo, input.RevisionNo, input.Body, input.Method),
            attachments, ct);

    private async Task<IActionResult> SubmitAttempt(AssignmentRecipient recipient, long actor, string before,
        string method, string? body, List<AssignmentFiles.Upload> uploads, DateTime now, IDbContextTransaction transaction, CancellationToken ct)
    {
        var staged = new List<InstitutionEvidence.StagedFile>();
        try
        {
            foreach (var upload in uploads) staged.Add(await files.Store(upload, actor, now, ct));
            if (staged.Count > 0)
            {
                db.AddRange(staged.Select(row => row.File));
                await db.SaveChangesAsync(ct);
            }
            var references = staged.Zip(uploads, (file, upload) => new Attachment(file.File.PublicId, upload.Name, upload.Hash)).ToArray();
            recipient.LastAttemptNo++;
            db.Add(new SubmissionAttempt { RecipientId = recipient.Id, AttemptNo = recipient.LastAttemptNo, Body = body,
                FileId = staged.FirstOrDefault()?.File.Id, SubmissionMethod = method,
                AttachmentsJson = references.Length == 0 ? null : JsonSerializer.Serialize(references, Json),
                SubmittedAtUtc = now, CreatedAtUtc = now });
            // A declaration creates an attempt. Only the Coach can add the receipt fact.
            recipient.Status = "Submitted";
            Audit(db, RecipientResource, recipient.Id, actor, "Student", "WorkSubmitted", before, recipient.Status,
                null, now, new { recipient.LastAttemptNo, recipient.AssignedRevisionNo, method });
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            foreach (var file in staged) file.Committed = true;
            return Ok(new { recipient.Status, recipient.LastAttemptNo });
        }
        finally
        {
            foreach (var file in staged) file.Dispose();
        }
    }

    private async Task<bool> ReadyForReview(AssignmentRecipient recipient, CancellationToken ct) =>
        !await db.Set<SubmissionAttempt>().AnyAsync(row => row.RecipientId == recipient.Id &&
            row.AttemptNo == recipient.LastAttemptNo && row.SubmissionMethod == "Physical" && row.ReceivedAtUtc == null, ct);

    [HttpPost("review/{initiativeId:guid}/{id:guid}/{recipientId:long}/receipt")]
    [RequestSizeLimit(65536)]
    public async Task<IActionResult> ConfirmReceipt(Guid initiativeId, Guid id, long recipientId, ReceiptInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        var initiative = await Lock(db, initiativeId, ct);
        if (initiative is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var assigned = InitiativeStaffAccess.CoachGroups(db, actor, initiativeId, now);
        var task = await db.Set<Assignment>().AsNoTracking().SingleOrDefaultAsync(row => row.PublicId == id &&
            assigned.Any(team => team.Id == row.GroupId), ct);
        if (task is null) return NotFound();
        var recipient = await db.Set<AssignmentRecipient>().AsNoTracking().SingleOrDefaultAsync(row => row.Id == recipientId &&
            row.AssignmentId == task.Id && row.PersonId != actor, ct);
        if (recipient is null || !await CurrentStudent(task.GroupId, initiative.Id, recipient.PersonId, ct)) return NotFound();
        var attempt = await db.Set<SubmissionAttempt>().SingleOrDefaultAsync(row => row.RecipientId == recipient.Id &&
            row.AttemptNo == input.AttemptNo && row.SubmissionMethod == "Physical", ct);
        if (attempt is null) return NotFound();
        if (attempt.ReceivedAtUtc != null) return Ok(new { receivedAtUtc = Utc(attempt.ReceivedAtUtc) });
        if (task.Status != "Published" || recipient.Status != "Submitted" || recipient.LastAttemptNo != input.AttemptNo)
            return Conflict("This attempt is no longer awaiting receipt.");
        attempt.ReceivedByPersonId = actor;
        attempt.ReceivedAtUtc = now;
        attempt.ReceiptNotes = input.Notes?.Trim();
        Audit(db, RecipientResource, recipient.Id, actor, "Coach", "PhysicalReceiptConfirmed", recipient.Status,
            recipient.Status, null, now, new { attempt.AttemptNo, attempt.Id });
        OperationalNotifications.Publish(db, recipient.PersonId, RecipientResource, recipient.Id, "PhysicalReceiptConfirmed", now);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { receivedAtUtc = Utc(attempt.ReceivedAtUtc) });
    }

    internal static object[] Resources(Assignment task) => (Assessment(task)?.Resources ?? []).Select(file => (object)new
        { file.Id, file.Name, url = $"/api/initiative-work/resources/{task.PublicId}/{file.Id}" }).ToArray();

    [HttpPost("coach/{initiativeId:guid}/{id:guid}/resources")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(AssignmentFiles.RequestLimit)]
    public async Task<IActionResult> AddResources(Guid initiativeId, Guid id, [FromForm] List<IFormFile> resources, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        if (resources.Count is < 1 or > AssignmentFiles.ResourceLimit)
            return BadRequest($"Choose between 1 and {AssignmentFiles.ResourceLimit} files.");
        List<AssignmentFiles.Upload> validated = [];
        try
        {
            foreach (var upload in resources) validated.Add(await files.Validate(upload, false, ct));
        }
        catch (InvalidDataException error) { return BadRequest(error.Message); }
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        if (await Lock(db, initiativeId, ct) is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var assigned = InitiativeStaffAccess.CoachGroups(db, actor, initiativeId, now);
        var task = await db.Set<Assignment>().SingleOrDefaultAsync(row => row.PublicId == id && row.AuthorPersonId == actor &&
            assigned.Any(team => team.Id == row.GroupId), ct);
        if (task is null) return NotFound();
        if (task.Status != "Published") return Conflict("Resource files can be added to published assignments only.");
        var assessment = Assessment(task) ?? new AssignmentAssessment();
        var current = assessment.Resources ?? [];
        if (current.Length + validated.Count > AssignmentFiles.ResourceLimit)
            return BadRequest($"An assignment can have up to {AssignmentFiles.ResourceLimit} resource files.");
        var staged = new List<InstitutionEvidence.StagedFile>();
        try
        {
            foreach (var upload in validated)
                staged.Add(await files.Store(upload, actor, now, ct, AssignmentFiles.ResourcePurpose));
            db.AddRange(staged.Select(row => row.File));
            var added = staged.Zip(validated, (file, upload) => new AssignmentFile(file.File.PublicId, upload.Name, upload.Hash)).ToArray();
            task.AssessmentJson = JsonSerializer.Serialize(assessment with { Resources = [.. current, .. added] }, Json);
            Audit(db, AssignmentResource, task.Id, actor, "Coach", "AssignmentResourcesAdded", task.Status, task.Status, null, now,
                new { files = added.Select(file => file.Name) });
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
            foreach (var file in staged) file.Committed = true;
            return Ok(new { resources = Resources(task) });
        }
        finally
        {
            foreach (var file in staged) file.Dispose();
        }
    }

    [HttpDelete("coach/{initiativeId:guid}/{id:guid}/resources/{fileId:guid}")]
    public async Task<IActionResult> RemoveResource(Guid initiativeId, Guid id, Guid fileId, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(IsolationLevel.Serializable, ct);
        if (await Lock(db, initiativeId, ct) is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        var assigned = InitiativeStaffAccess.CoachGroups(db, actor, initiativeId, now);
        var task = await db.Set<Assignment>().SingleOrDefaultAsync(row => row.PublicId == id && row.AuthorPersonId == actor &&
            assigned.Any(team => team.Id == row.GroupId), ct);
        if (task is null || Assessment(task) is not { Resources: { } current } assessment ||
            current.SingleOrDefault(file => file.Id == fileId) is not { } removed) return NotFound();
        if (task.Status != "Published") return Conflict("Resource files of closed assignments are kept as history.");
        task.AssessmentJson = JsonSerializer.Serialize(assessment with
            { Resources = current.Length == 1 ? null : current.Where(file => file.Id != fileId).ToArray() }, Json);
        // Earlier versions in HistoryJson can still reference the file, so it stays available.
        Audit(db, AssignmentResource, task.Id, actor, "Coach", "AssignmentResourceRemoved", task.Status, task.Status, null, now,
            new { file = removed.Name });
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(new { resources = Resources(task) });
    }

    [HttpGet("resources/{assignmentId:guid}/{fileId:guid}")]
    public async Task<IActionResult> DownloadResource(Guid assignmentId, Guid fileId, [FromQuery] bool preview, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        var row = await Assignments(db).SingleOrDefaultAsync(item => item.Task.PublicId == assignmentId && item.Task.Status != "Draft", ct);
        if (row is null) return NotFound();
        var reference = (Assessment(row.Task)?.Resources ?? []).Concat(History(row.Task).SelectMany(version =>
            version.Assessment?.Resources ?? [])).FirstOrDefault(file => file.Id == fileId);
        if (reference is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        // Recipients keep access to the brief they were given, as they do to their own attempts.
        if (!await db.Set<AssignmentRecipient>().AnyAsync(item => item.AssignmentId == row.Task.Id && item.PersonId == actor, ct) &&
            !await Supervisor(db, actor, row.Initiative.Id, now, ct) &&
            !await InitiativeStaffAccess.CoachGroups(db, actor, row.Initiative.PublicId, now).AnyAsync(team => team.Id == row.Team.Id, ct))
            return NotFound();
        var file = await db.SecureFile.AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == fileId &&
            item.OwnerPersonId == row.Task.AuthorPersonId && item.Purpose == AssignmentFiles.ResourcePurpose, ct);
        if (file is null || files.Open(file) is not { } stream) return NotFound();
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        Response.Headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
        return preview && AssignmentFiles.Previewable(file.MimeType)
            ? File(stream, file.MimeType, enableRangeProcessing: true) : File(stream, file.MimeType, reference.Name, enableRangeProcessing: true);
    }

    [HttpGet("files/{attemptId:long}/{fileId:guid}")]
    public async Task<IActionResult> Download(long attemptId, Guid fileId, [FromQuery] bool preview, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long actor) return Unauthorized();
        var row = await (from attempt in db.Set<SubmissionAttempt>().AsNoTracking()
                         join recipient in db.Set<AssignmentRecipient>() on attempt.RecipientId equals recipient.Id
                         join assignment in Assignments(db) on recipient.AssignmentId equals assignment.Task.Id
                         where attempt.Id == attemptId && assignment.Task.Status != "Draft"
                         select new { attempt.AttachmentsJson, recipient.PersonId, assignment.Team, assignment.Initiative })
            .SingleOrDefaultAsync(ct);
        if (row is null) return NotFound();
        var reference = Read<Attachment[]>(row.AttachmentsJson)?.SingleOrDefault(file => file.Id == fileId);
        if (reference is null) return NotFound();
        var now = PersonalRecords.Now(clock);
        if (row.PersonId != actor && !await Supervisor(db, actor, row.Initiative.Id, now, ct) &&
            !(await InitiativeStaffAccess.CoachGroups(db, actor, row.Initiative.PublicId, now).AnyAsync(team => team.Id == row.Team.Id, ct) &&
              await CurrentStudent(row.Team.Id, row.Initiative.Id, row.PersonId, ct))) return NotFound();
        var file = await db.SecureFile.AsNoTracking().SingleOrDefaultAsync(rowFile =>
            rowFile.PublicId == fileId && rowFile.OwnerPersonId == row.PersonId, ct);
        if (file is null || files.Open(file) is not { } stream) return NotFound();
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        Response.Headers["Content-Security-Policy"] = "default-src 'none'; sandbox";
        return preview && AssignmentFiles.Previewable(file.MimeType)
            ? File(stream, file.MimeType, enableRangeProcessing: true) : File(stream, file.MimeType, reference.Name, enableRangeProcessing: true);
    }
}
