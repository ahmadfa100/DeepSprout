using DeepSprout.Domain.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

// The optional Institution cover image. The applicant adds or replaces it while the application is open;
// adding one never changes the application's review or the Institution's verification.
public sealed partial class InstitutionsController
{
    private const int CoverRequestLimit = InstitutionCovers.MaxBytes + 64 * 1024;
    private const string CoverClosed = "The cover image can be changed while your application is waiting for review.";

    public sealed class CoverUpload
    {
        public IFormFile? Cover { get; set; }
    }

    [HttpPut("applications/{id:guid}/cover")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(CoverRequestLimit)]
    [RequestFormLimits(MultipartBodyLengthLimit = CoverRequestLimit)]
    public async Task<IActionResult> UploadCover(Guid id, [FromForm] CoverUpload upload, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        byte[] bytes;
        string mime;
        try { (bytes, mime) = await covers.Validate(upload.Cover, ct); }
        catch (InstitutionCovers.RejectedImage ex) { return BadRequest(ex.Message); }

        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var row = await LockCase(id).SingleOrDefaultAsync(x => x.ApplicantPersonId == actor, ct);
        if (row is null) return NotFound();
        var org = await db.Set<Organization>().SingleAsync(x => x.Id == row.OrganizationId, ct);
        if (row.Status is not ("Submitted" or "MoreInfo") || org.Status != "Applied") return Conflict(CoverClosed);

        var previous = InstitutionCovers.Read(org.ProfileJson);
        var cover = await covers.Save(org.PublicId, bytes, mime, PersonalRecords.Now(clock), ct);
        try
        {
            org.ProfileJson = InstitutionCovers.Write(org.ProfileJson, cover);
            await db.SaveChangesAsync(ct);
            await transaction.CommitAsync(ct);
        }
        catch
        {
            covers.Delete(cover);
            throw;
        }
        covers.Delete(previous);
        return Ok(CoverView(cover, $"/api/institutions/applications/{row.PublicId}/cover"));
    }

    [HttpDelete("applications/{id:guid}/cover")]
    public async Task<IActionResult> RemoveCover(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        var row = await LockCase(id).SingleOrDefaultAsync(x => x.ApplicantPersonId == actor, ct);
        if (row is null) return NotFound();
        var org = await db.Set<Organization>().SingleAsync(x => x.Id == row.OrganizationId, ct);
        if (row.Status is not ("Submitted" or "MoreInfo") || org.Status != "Applied") return Conflict(CoverClosed);
        var previous = InstitutionCovers.Read(org.ProfileJson);
        org.ProfileJson = InstitutionCovers.Write(org.ProfileJson, null);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        covers.Delete(previous);
        return NoContent();
    }

    // The applicant and Platform Admins (who review the application) can see the cover.
    [HttpGet("applications/{id:guid}/cover")]
    public async Task<IActionResult> ApplicationCover(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var admin = await PersonalRecords.PlatformAdminId(db, User, ct) is not null;
        var profile = await (from row in Cases.AsNoTracking()
                             join org in db.Organization.AsNoTracking() on row.OrganizationId equals org.Id
                             where row.PublicId == id && (admin || row.ApplicantPersonId == actor)
                             select org.ProfileJson).SingleOrDefaultAsync(ct);
        return ServeCover(profile);
    }

    // A verified Institution's members can see its cover.
    [HttpGet("mine/{id:guid}/cover")]
    public async Task<IActionResult> InstitutionCover(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var profile = await InstitutionAccess.VerifiedInstitutions(db, actor).AsNoTracking()
            .Where(org => org.PublicId == id).Select(org => org.ProfileJson).SingleOrDefaultAsync(ct);
        return ServeCover(profile);
    }

    private IActionResult ServeCover(string? profileJson)
    {
        var cover = InstitutionCovers.Read(profileJson);
        if (covers.Open(cover) is not { } stream) return NotFound();
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        Response.Headers["Content-Security-Policy"] = "default-src 'none'";
        return File(stream, cover!.MimeType);
    }

    private static object? CoverView(InstitutionCovers.Cover? cover, string url) => cover is null ? null
        : new { url = $"{url}?v={cover.Key[33..41]}", cover.MimeType, cover.Bytes, cover.UploadedAtUtc };
}
