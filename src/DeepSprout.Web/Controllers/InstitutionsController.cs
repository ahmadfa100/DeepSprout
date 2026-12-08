using System.Net.Mail;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Data.SqlClient;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[Route("api/institutions")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed partial class InstitutionsController(DeepSproutV5DbContext db, TimeProvider clock, InstitutionEvidence evidence,
    InstitutionDocumentDrafts documents, InstitutionEvidenceRecovery recovery, InstitutionCovers covers) : ControllerBase
{
    private const int UploadRequestLimit = InstitutionEvidence.MaxBytes + 64 * 1024;
    private const string ValidateAgain = "Document validation expired or the document changed. Validate the document again before submitting.";
    private const string ValidationUnavailable = "We could not validate the document. Please try again or choose another file.";
    private const string NotVerified = "Confirm your account email before submitting an Institution application.";
    private static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web);
    // "city" holds the Institution's governorate; the country is always Jordan in the first release.
    private static readonly string[] Required = ["entityName", "institutionType", "sector", "city",
        "officialEmail", "phone", "representative", "position"];
    private static readonly string[] Optional = ["registrationNumber", "issuingAuthority", "description", "website", "response"];
    private static readonly Dictionary<string, string> Types = new()
    {
        ["School"] = "School licence, registration, or proof from an educational authority.",
        ["University / college"] = "Official registration, accreditation, or equivalent institutional recognition.",
        ["Youth center"] = "Upload a registration certificate or an official letter from the organization responsible for your center.",
        ["Public library"] = "Official government, municipal, or operator confirmation.",
        ["Non-profit / NGO"] = "An official NGO or association registration certificate.",
        ["Community center"] = "Registration or confirmation from the legally responsible operator.",
        ["Sports club"] = "Club registration or the relevant licence.",
        ["Cultural center"] = "Official registration or proof from the operating authority.",
        ["Training center"] = "Institution registration or the relevant training licence.",
        ["Other"] = "Official proof that establishes the Institution’s existence for Admin review."
    };
    private static readonly HashSet<string> Sectors = ["Government / public", "Private", "Non-profit / civil society",
        "Semi-government", "International organization", "Community or volunteer group"];

    private IQueryable<VerificationCase> Cases => db.Set<VerificationCase>().Where(row => row.Kind == "Institution");

    public sealed record ApplicationInput(Guid RequestId, Dictionary<string, string?>? Fields, bool Declaration,
        string? ExpectedVersion, Guid DocumentToken);
    public sealed record DecisionInput(string? Decision, string? Reason, string? Version, bool InstitutionConfirmed, bool AuthorityConfirmed);
    public sealed class UploadInput
    {
        public Guid RequestId { get; set; }
        public Guid? ApplicationId { get; set; }
        public IFormFile? Document { get; set; }
    }

    [HttpGet("application-requirements")]
    public async Task<IActionResult> Requirements(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        return Ok(new { types = Types, sectors = Sectors, governorates = JordanLocations.Governorates,
            maxBytes = InstitutionEvidence.MaxBytes, coverMaxBytes = InstitutionCovers.MaxBytes,
            emailConfirmed = await ConfirmedEmail(actor, ct) });
    }
    private sealed record Claim(Dictionary<string, string> Fields, string[] AudienceAges, DateTime DeclaredAtUtc);

    [HttpGet("applications")]
    public async Task<IActionResult> MyApplications(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var rows = await Cases.AsNoTracking().Where(row => row.ApplicantPersonId == actor)
            .OrderByDescending(row => row.Id).ToListAsync(ct);
        return Ok(rows.Select(Summary));
    }

    [HttpGet("applications/{id:guid}")]
    public async Task<IActionResult> MyApplication(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var row = await Cases.AsNoTracking().SingleOrDefaultAsync(x => x.PublicId == id && x.ApplicantPersonId == actor, ct);
        return row is null ? NotFound() : Ok(await Detail(row, showAdminNames: false, ct));
    }

    [HttpPost("application-document")]
    [Consumes("multipart/form-data")]
    [RequestSizeLimit(UploadRequestLimit)]
    [RequestFormLimits(MultipartBodyLengthLimit = UploadRequestLimit, ValueLengthLimit = 256)]
    public async Task<IActionResult> ValidateDocument([FromForm] UploadInput upload, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        if (!await ConfirmedEmail(actor, ct)) return Conflict(NotVerified);
        if (upload.RequestId == Guid.Empty) return BadRequest("Reload the application and choose a document.");
        VerificationCase? row = null;
        if (upload.ApplicationId is { } id)
        {
            row = await Cases.AsNoTracking().SingleOrDefaultAsync(x => x.PublicId == id && x.ApplicantPersonId == actor, ct);
            if (row is null) return NotFound();
            if (row.Status != "MoreInfo") return Conflict("This application cannot receive document updates.");
        }

        var key = new InstitutionDocumentDrafts.Key(actor, upload.RequestId, upload.ApplicationId);
        var pending = documents.Begin(key);
        if (pending is null) return Conflict("The application is being submitted. Try again after submission finishes.");
        if (Request.Form.Files.Count != (upload.Document is null ? 0 : 1))
            return BadRequest("Attach one official PDF or Word document.");
        if (!await documents.TryStartValidation(ct)) return StatusCode(503, ValidationUnavailable);
        try
        {
            var validated = upload.Document is not null ? await evidence.Validate(upload.Document, ct) :
                row is not null ? await evidence.ValidateExisting(await FindEvidence(row, ct), actor, ct) : null;
            if (validated is null) return BadRequest("Choose an official PDF or Word document to validate.");
            if (!documents.Accept(key, pending, validated)) return Conflict(ValidateAgain);
            return Ok(new { documentToken = pending.Token, pending.ExpiresAt, status = validated.Status });
        }
        catch (InstitutionEvidence.RejectedDocument ex) { return BadRequest(ex.Message); }
        catch (InvalidDataException) { return BadRequest(ValidationUnavailable); }
        catch (IOException) { return StatusCode(503, ValidationUnavailable); }
        catch (UnauthorizedAccessException) { return StatusCode(503, ValidationUnavailable); }
        finally { documents.EndValidation(); }
    }

    [HttpPost("applications")]
    [HttpPut("applications/{id:guid}")]
    [Consumes("application/json")]
    [RequestSizeLimit(32 * 1024)]
    public async Task<IActionResult> Save(Guid? id, [FromBody] ApplicationInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        if (!await ConfirmedEmail(actor, ct)) return Conflict(NotVerified);
        var now = PersonalRecords.Now(clock);
        var error = Validate(input, now, out var claim);
        if (error is not null) return BadRequest(error);
        try { return await SaveCase(id, actor, input, claim, now, ct); }
        catch (IOException) { return StatusCode(503, "Evidence storage is temporarily unavailable. Try again."); }
        catch (UnauthorizedAccessException) { return StatusCode(503, "Evidence storage is temporarily unavailable. Try again."); }
    }

    private async Task<IActionResult> SaveCase(Guid? id, long actor, ApplicationInput input, Claim claim, DateTime now, CancellationToken ct)
    {
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await LockApplications(ct);
        var person = await LockPerson(actor, ct);
        if (person is not { Status: "Active" }) return Unauthorized();
        if (!await ConfirmedEmail(actor, ct)) return Conflict(NotVerified);
        var row = id is { } existingId
            ? await LockCase(existingId).SingleOrDefaultAsync(x => x.ApplicantPersonId == actor, ct)
            : null;
        var before = row?.Status;
        var key = new InstitutionDocumentDrafts.Key(actor, input.RequestId, id);
        var upload = documents.Find(key, input.DocumentToken);
        if (id.HasValue)
        {
            if (row is null) return NotFound();
            if (row.Status != "MoreInfo" || input.ExpectedVersion != Convert.ToBase64String(row.RowVersion))
                return Conflict("This application changed. Open its current status before editing.");
        }
        else
        {
            // Serializing on the Person prevents two submissions from creating duplicate cases.
            var existing = await db.Set<VerificationCase>().AsNoTracking().SingleOrDefaultAsync(x => x.PublicId == input.RequestId, ct);
            if (existing is not null)
            {
                if (existing.ApplicantPersonId != actor || existing.Kind != "Institution" || !SameClaim(ReadClaim(existing), claim))
                    return Conflict("This submission reference is already in use.");
                var matchingFile = upload?.SavedFileId is { } savedFile && savedFile == existing.EvidenceFileId;
                if (!matchingFile && upload?.Document?.Bytes is { } bytes)
                    matchingFile = await evidence.MatchesStoredUpload(bytes, await FindEvidence(existing, ct), actor, ct);
                return matchingFile ? Ok(Summary(existing)) : UnprocessableEntity(ValidateAgain);
            }
        }
        if (upload?.Document is not { } validated) return UnprocessableEntity(ValidateAgain);
        if (validated.Bytes is null &&
            (row is null || !await evidence.MatchesExisting(validated, await FindEvidence(row, ct), actor, ct)))
            return UnprocessableEntity(ValidateAgain);
        var rowId = row?.Id ?? 0;
        var country = claim.Fields["country"];
        var candidates = await (from candidate in Cases.AsNoTracking()
            join organization in db.Organization.AsNoTracking() on candidate.OrganizationId equals organization.Id
            where candidate.Id != rowId && candidate.Status != "Rejected" && organization.CountryCode == country &&
                (candidate.ApplicantPersonId == actor || organization.Status == "Verified" || organization.Status == "Applied")
            select candidate).ToListAsync(ct);
        var ownOrganizationId = row?.OrganizationId;
        if (candidates.Any(candidate => SameInstitution(ReadClaim(candidate), claim)) ||
            await db.Organization.AnyAsync(existing => existing.Id != ownOrganizationId &&
                existing.Status == "Verified" && existing.Kind == "Institution" && existing.CountryCode == country &&
                existing.Name == claim.Fields["entityName"] && existing.HeadquartersCity == claim.Fields["city"], ct))
            return Conflict("An application for this Institution already exists. Open your application status if you started it.");


        var org = row is null ? new Organization { Kind = "Institution", Status = "Applied", CreatedAtUtc = now }
            : await db.Set<Organization>().SingleAsync(x => x.Id == row.OrganizationId, ct);
        if (org.Status != "Applied") return Conflict("This Institution cannot receive application updates.");
        // Claim the receipt after the database and storage reads so replacement cannot race the save.
        using var submission = documents.Claim(key, upload);
        if (submission is null) return UnprocessableEntity(ValidateAgain);
        org.Name = claim.Fields["entityName"];
        org.CountryCode = claim.Fields["country"];
        org.HeadquartersCity = claim.Fields["city"];
        org.OfficialContactEmail = claim.Fields["officialEmail"];
        // Keep the representative's direct contact and declarations in the private verification case.
        // The cover image reference is kept when the profile fields are rewritten.
        org.ProfileJson = InstitutionCovers.Write(JsonSerializer.Serialize(claim.Fields.Where(item =>
            item.Key is "institutionType" or "sector" or "description" or "website").ToDictionary(), Json),
            InstitutionCovers.Read(org.ProfileJson));
        if (row is null)
        {
            db.Add(org);
            await db.SaveChangesAsync(ct);
            row = new VerificationCase { PublicId = input.RequestId, Kind = "Institution", OrganizationId = org.Id,
                ApplicantPersonId = actor, CreatedAtUtc = now };
        }
        var previousClaim = row.ClaimJson;
        SecureFile? previousFile = null;
        using var staged = validated.Bytes is not null ? await evidence.Store(validated, actor, now, ct) : null;
        if (staged is not null)
        {
            previousFile = await FindEvidence(row, ct);
            if (previousFile is not null)
            {
                db.Attach(previousFile);
                previousFile.Status = "Deleted";
                previousFile.DeletedAtUtc = now;
            }
            db.Add(staged.File);
            await db.SaveChangesAsync(ct);
            row.EvidenceFileId = staged.File.Id;
        }
        row.Status = "Submitted";
        row.ClaimJson = JsonSerializer.Serialize(claim, Json);
        row.SubmittedAtUtc = now;
        row.DecidedByPersonId = null;
        row.DecidedAtUtc = null;
        row.DecisionReason = null;
        if (row.Id == 0) db.Add(row);
        try { await db.SaveChangesAsync(ct); }
        catch (DbUpdateException ex) when (ex.InnerException is SqlException { Number: 2601 or 2627 })
        { return Conflict("This submission reference is already in use."); }
        AddAudit(row, actor, "Individual", before, id.HasValue ? "Resubmitted" : "Submitted", null,
            previousClaim, now);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(CancellationToken.None);
        if (staged is not null) staged.Committed = true;
        if (row.EvidenceFileId is { } fileId) documents.Finish(key, upload, fileId);
        if (previousFile is not null) evidence.RemoveReplacedFile(previousFile);
        return Ok(Summary(row));
    }

    [HttpGet("verification")]
    public async Task<IActionResult> Queue([FromQuery] bool decided, [FromQuery] int page, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        if (page < 0 || page > 10000) return BadRequest("Invalid page.");
        var cases = Cases.AsNoTracking().Where(row => decided
            ? row.Status != "Submitted" && row.Status != "MoreInfo"
            : row.Status == "Submitted" || row.Status == "MoreInfo");
        var rows = await (from row in cases
                          join person in db.Set<Person>() on row.ApplicantPersonId equals person.Id
                          orderby row.Id descending
                          select new { Case = row, ApplicantName = person.DisplayName })
            .Skip(page * 30).Take(31).ToListAsync(ct);
        return Ok(new { items = rows.Take(30).Select(row => QueueItem(row.Case, row.ApplicantName)),
            hasMore = rows.Count > 30 });
    }

    [HttpGet("verification/{id:guid}")]
    public async Task<IActionResult> Review(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var row = await Cases.AsNoTracking().SingleOrDefaultAsync(x => x.PublicId == id, ct);
        if (row is null) return NotFound();
        var person = await db.Set<Person>().AsNoTracking().SingleAsync(x => x.Id == row.ApplicantPersonId, ct);
        var user = await db.Set<ApplicationUser>().AsNoTracking().SingleOrDefaultAsync(x => x.PersonId == person.Id, ct);
        var verified = user?.EmailConfirmed == true && person.NormalizedEmail == user.NormalizedEmail;
        var file = await FindEvidence(row, ct);
        using var available = evidence.Open(file, row.ApplicantPersonId);
        return Ok(new { application = await Detail(row, showAdminNames: true, ct), applicant = new { name = person.DisplayName,
            person.Status, email = user?.Email, verified }, approvalBlocked = ApprovalBlock(row, person, verified, available is not null) });
    }

    [HttpPost("verification/{id:guid}")]
    public async Task<IActionResult> Decide(Guid id, DecisionInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is not { } actor) return Forbid();
        if (input.Decision is not ("Approved" or "Rejected" or "MoreInfo"))
            return BadRequest("Choose a valid decision.");
        var reason = input.Reason?.Trim();
        if (reason?.Length > 1000 || (input.Decision != "Approved" && string.IsNullOrEmpty(reason)))
            return BadRequest("Enter a decision reason of up to 1,000 characters.");
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        await LockApplications(ct);
        if (await LockPerson(actor, ct) is not { PlatformRole: "Admin", Status: "Active" }) return Forbid();
        var row = await LockCase(id).SingleOrDefaultAsync(ct);
        if (row is null) return NotFound();
        if (row.ApplicantPersonId == actor) return Forbid();
        if (input.Version != Convert.ToBase64String(row.RowVersion) || row.Status is not ("Submitted" or "MoreInfo") ||
            row.Status == input.Decision)
            return Conflict("The application has already changed. Reload it before making a decision.");

        if (input.Decision == "Approved")
        {
            if (!input.InstitutionConfirmed || !input.AuthorityConfirmed)
                return BadRequest("Confirm that you verified the Institution and the applicant’s authority.");
            var applicant = await LockPerson(row.ApplicantPersonId, ct);
            var verified = await ConfirmedEmail(row.ApplicantPersonId, ct);
            using var document = evidence.Open(await FindEvidence(row, ct), row.ApplicantPersonId);
            if (ApprovalBlock(row, applicant, verified, document is not null) is { } block) return Conflict(block);
            var claim = ReadClaim(row)!;
            var approved = await Cases.AsNoTracking().Where(item => item.Id != row.Id && item.Status == "Approved")
                .ToListAsync(ct);
            if (approved.Any(item => SameInstitution(ReadClaim(item), claim)))
                return Conflict("This Institution already has a verified record.");
        }
        var org = await db.Set<Organization>().SingleAsync(x => x.Id == row.OrganizationId, ct);
        if (org.Status != "Applied") return Conflict("This Institution is no longer awaiting verification.");
        var now = PersonalRecords.Now(clock);
        var before = row.Status;
        row.Status = input.Decision;
        row.DecidedByPersonId = actor;
        row.DecidedAtUtc = now;
        row.DecisionReason = string.IsNullOrEmpty(reason) ? "Institution and applicant authority verified." : reason;
        if (row.Status == "Rejected") org.Status = "Closed";
        if (row.Status == "Approved")
        {
            org.Status = "Verified";
            var member = await db.OrganizationMember.Where(item => item.OrganizationId == org.Id &&
                item.PersonId == row.ApplicantPersonId).OrderByDescending(item => item.Status == "Active")
                .ThenByDescending(item => item.Id).FirstOrDefaultAsync(ct);
            if (member is null)
            {
                member = new OrganizationMember { OrganizationId = org.Id, PersonId = row.ApplicantPersonId, CreatedAtUtc = now };
                db.Add(member);
            }
            member.Status = "Active";
            member.GrantedByPersonId = actor;
            member.GrantedAtUtc = now;
            member.RevokedAtUtc = null;
            member.RevokeReason = null;
        }
        var checks = row.Status == "Approved" ? JsonSerializer.Serialize(new { input.InstitutionConfirmed, input.AuthorityConfirmed }, Json) : null;
        AddAudit(row, actor, "Admin", before, "Decision", row.DecisionReason, checks, now);
        InAppNotifications.Add(db, row.ApplicantPersonId, InAppNotifications.InstitutionVerification, row.Id,
            "institution.verification.decision", now, status: row.Status,
            reason: row.Status == "Rejected" ? row.DecisionReason : null);
        await db.SaveChangesAsync(ct);
        await transaction.CommitAsync(ct);
        return Ok(Summary(row));
    }

    [HttpGet("verification/{id:guid}/evidence")]
    public Task<IActionResult> DownloadEvidence(Guid id, CancellationToken ct) => ServeEvidence(id, preview: false, ct);

    [HttpGet("verification/{id:guid}/evidence/view")]
    public Task<IActionResult> ViewEvidence(Guid id, CancellationToken ct) => ServeEvidence(id, preview: true, ct);

    private async Task<IActionResult> ServeEvidence(Guid id, bool preview, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var row = await Cases.AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == id, ct);
        if (row is null) return NotFound();
        var file = await FindEvidence(row, ct);
        if (file is null || (preview && !InstitutionEvidence.CanPreview(file)) ||
            evidence.Open(file, row.ApplicantPersonId) is not { } stream)
            return NotFound("This document is unavailable for review.");
        Response.Headers["X-Content-Type-Options"] = "nosniff";
        Response.Headers["Referrer-Policy"] = "no-referrer";
        Response.Headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";
        if (!preview) return File(stream, "application/octet-stream", InstitutionEvidence.DownloadName(file));
        Response.Headers.ContentDisposition = "inline; filename=\"institution-evidence.pdf\"";
        return File(stream, file.MimeType, enableRangeProcessing: true);
    }

    [HttpPost("verification/{id:guid}/evidence/rescan")]
    public async Task<IActionResult> RescanEvidence(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var row = await Cases.AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == id, ct);
        if (row is null) return NotFound();
        var file = await FindEvidence(row, ct);
        if (file is null) return Conflict("This application has no document to screen.");
        using (var available = evidence.Open(file, row.ApplicantPersonId))
            if (available is not null) return Ok(new { status = "Available" });
        if (file.Status != "Quarantined") return Conflict("The submitted document is unavailable. Request a replacement.");

        return (await recovery.Screen(db, row.Id, file, ct)) switch
        {
            InstitutionEvidence.Screening.Clean => Ok(new { status = "Available" }),
            InstitutionEvidence.Screening.Rejected => Conflict("The document could not be cleared for review."),
            InstitutionEvidence.Screening.Missing => Conflict("The submitted document is unavailable."),
            _ => StatusCode(503, "The document is still being prepared for review.")
        };
    }

    private Task<SecureFile?> FindEvidence(VerificationCase row, CancellationToken ct) =>
        db.SecureFile.AsNoTracking().SingleOrDefaultAsync(file => file.Id == row.EvidenceFileId &&
            file.OwnerPersonId == row.ApplicantPersonId && file.Purpose == InstitutionEvidence.Purpose && file.DeletedAtUtc == null, ct);

    private Task<bool> ConfirmedEmail(long personId, CancellationToken ct) =>
        (from user in db.Set<ApplicationUser>()
         join person in db.Person on user.PersonId equals person.Id
         where person.Id == personId && person.Status == "Active" && user.EmailConfirmed &&
             user.NormalizedEmail != null && user.NormalizedEmail == person.NormalizedEmail
         select user.Id).AnyAsync(ct);

    private static string? ApprovalBlock(VerificationCase row, Person? applicant, bool verified, bool documentAvailable)
    {
        if (row.Status is not ("Submitted" or "MoreInfo")) return "Approval requires a submitted application.";
        if (applicant?.Status != "Active") return "The applicant account must be active.";
        if (!verified) return "The applicant must confirm their account email.";
        if (!documentAvailable) return "Approval becomes available when the verification document is ready to review.";
        return ReadClaim(row) is { } claim && claim.DeclaredAtUtc != default ? null : "The applicant must confirm their authority.";
    }

    private Task<int> LockApplications(CancellationToken ct) => InstitutionEvidenceRecovery.LockApplications(db, ct);

    [HttpGet("mine")]
    [HttpGet("mine/{id:guid}")]
    public async Task<IActionResult> MyInstitutions(Guid? id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not { } actor) return Unauthorized();
        var members = InstitutionAccess.VerifiedInstitutions(db, actor).AsNoTracking();
        if (id.HasValue)
        {
            var org = await members.SingleOrDefaultAsync(x => x.PublicId == id, ct);
            return org is null ? NotFound() : Ok(InstitutionView(org));
        }
        return Ok((await members.OrderBy(x => x.Name).ToListAsync(ct)).Select(InstitutionView));
    }

    private static object InstitutionView(Organization org) => new { id = org.PublicId, org.Name, org.Status,
        org.CountryCode, org.HeadquartersCity, org.OfficialContactEmail,
        cover = CoverView(InstitutionCovers.Read(org.ProfileJson), $"/api/institutions/mine/{org.PublicId}/cover") };

    private Task<Person?> LockPerson(long id, CancellationToken ct) => db.Set<Person>()
        .FromSqlInterpolated($"SELECT * FROM [iam].[Person] WITH (UPDLOCK) WHERE [Id] = {id}").SingleOrDefaultAsync(ct);

    private IQueryable<VerificationCase> LockCase(Guid id) => db.Set<VerificationCase>()
        .FromSqlInterpolated($"SELECT * FROM [org].[VerificationCase] WITH (UPDLOCK) WHERE [PublicId] = {id} AND [Kind] = 'Institution'");

    private object Summary(VerificationCase row) => new { id = row.PublicId, row.Status,
        name = ReadClaim(row)?.Fields.GetValueOrDefault("entityName") ?? "Institution application",
        row.SubmittedAtUtc, row.DecidedAtUtc, row.DecisionReason, version = Convert.ToBase64String(row.RowVersion) };

    private object QueueItem(VerificationCase row, string applicantName)
    {
        var fields = ReadClaim(row)?.Fields;
        return new { summary = Summary(row), applicantName, details = new {
            institutionType = fields?.GetValueOrDefault("institutionType"),
            sector = fields?.GetValueOrDefault("sector"),
            city = fields?.GetValueOrDefault("city"),
            description = fields?.GetValueOrDefault("description"),
            position = fields?.GetValueOrDefault("position")
        } };
    }

    private async Task<object> Detail(VerificationCase row, bool showAdminNames, CancellationToken ct)
    {
        var history = await (from audit in db.Set<AuditEvent>().AsNoTracking()
            join person in db.Set<Person>() on audit.ActorPersonId equals (long?)person.Id into actors
            from person in actors.DefaultIfEmpty()
            where audit.ResourceKind == "org.VerificationCase" && audit.ResourceId == row.Id
            orderby audit.Id
            select new { audit.Action, audit.BeforeStatus, audit.AfterStatus, audit.Reason, audit.AtUtc,
                actor = !showAdminNames && audit.ActorCapacity == "Admin" ? "Platform Admin" :
                    person == null ? null : person.DisplayName }).ToListAsync(ct);
        var organization = await db.Set<Organization>().Where(x => x.Id == row.OrganizationId)
            .Select(x => new { x.Status, x.ProfileJson }).SingleAsync(ct);
        var organizationStatus = organization.Status;
        var file = await FindEvidence(row, ct);
        using var available = evidence.Open(file, row.ApplicantPersonId);
        var document = file is null ? null : new { name = InstitutionEvidence.DownloadName(file), file.Bytes,
            createdAtUtc = DateTime.SpecifyKind(file.CreatedAtUtc, DateTimeKind.Utc),
            status = available is not null ? "Available" : file.Status == "Quarantined" ? "Quarantined" : "Unavailable",
            previewUrl = showAdminNames && available is not null && InstitutionEvidence.CanPreview(file)
                ? $"/api/institutions/verification/{row.PublicId}/evidence/view" : null,
            downloadUrl = showAdminNames && available is not null ? $"/api/institutions/verification/{row.PublicId}/evidence" : null };
        return new { summary = Summary(row), claim = ReadClaim(row), organizationStatus, history, document,
            cover = CoverView(InstitutionCovers.Read(organization.ProfileJson), $"/api/institutions/applications/{row.PublicId}/cover") };
    }

    private void AddAudit(VerificationCase row, long actor, string capacity, string? before, string action,
        string? reason, string? previousClaim, DateTime now) => db.Add(new AuditEvent {
        ActorPersonId = actor, ActorCapacity = capacity, ResourceKind = "org.VerificationCase", ResourceId = row.Id,
        Action = action, BeforeStatus = before, AfterStatus = row.Status, Reason = reason, DetailJson = previousClaim,
        AtUtc = now, CreatedAtUtc = now
    });

    private static Claim? ReadClaim(VerificationCase row)
    {
        try { return JsonSerializer.Deserialize<Claim>(row.ClaimJson, Json) is { Fields: not null, AudienceAges: not null } claim ? claim : null; }
        catch (JsonException) { return null; }
    }

    private static bool SameInstitution(Claim? saved, Claim next)
    {
        if (saved is null) return false;
        bool Same(string key) => string.Equals(saved.Fields.GetValueOrDefault(key), next.Fields.GetValueOrDefault(key),
            StringComparison.OrdinalIgnoreCase);
        if (!Same("country")) return false;
        return (Same("entityName") && Same("city")) ||
            (next.Fields.ContainsKey("registrationNumber") && Same("registrationNumber") &&
                (!saved.Fields.ContainsKey("issuingAuthority") || !next.Fields.ContainsKey("issuingAuthority") || Same("issuingAuthority")));
    }

    private static bool SameClaim(Claim? saved, Claim next) => saved is not null &&
        saved.Fields.Count == next.Fields.Count && next.Fields.All(field => saved.Fields.GetValueOrDefault(field.Key) == field.Value) &&
        saved.AudienceAges.Order(StringComparer.Ordinal).SequenceEqual(next.AudienceAges.Order(StringComparer.Ordinal));

    private static string? Validate(ApplicationInput input, DateTime now, out Claim claim)
    {
        var fields = new Dictionary<string, string>();
        claim = new Claim(fields, [], now);
        if (input.RequestId == Guid.Empty || !input.Declaration || input.Fields is null)
            return "Complete the application and confirm the declaration.";
        foreach (var key in Required.Concat(Optional))
        {
            var value = input.Fields.GetValueOrDefault(key)?.Trim() ?? "";
            var max = key switch { "response" => 2000, "officialEmail" => 254,
                "entityName" or "city" => 120, "phone" or "repPhone" => 40, _ => 200 };
            if (value.Length > max || (Required.Contains(key) && value.Length == 0))
                return $"Check the {key} field. The maximum is {max} characters.";
            if (value.Length > 0) fields[key] = value;
        }

        if (!JordanLocations.IsGovernorate(fields["city"]))
            return "Choose your Institution's governorate in Jordan.";
        fields["country"] = JordanLocations.CountryCode;
        if (!MailAddress.TryCreate(fields["officialEmail"], out var email) || email.Address != fields["officialEmail"])
            return "Enter a valid official email.";
        if (fields.TryGetValue("website", out var website) && (!Uri.TryCreate(website, UriKind.Absolute, out var address) ||
            address.Scheme is not ("https" or "http") || address.UserInfo.Length != 0))
            return "Enter the full official website address beginning with https:// or http://.";
        if (!Types.ContainsKey(fields["institutionType"]) || !Sectors.Contains(fields["sector"]))
            return "Choose an Institution type and sector.";
        return null;
    }
}
