using System.ComponentModel.DataAnnotations;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.Identity;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/admin")]
public sealed class AdminGovernanceController(DeepSproutV5DbContext db, OutdoorActivityBookings bookings, TimeProvider clock)
    : ControllerBase
{
    private const int PageSize = 30;
    private const string Suspend = "SuspendPublication";
    private const string Restore = "RestorePublication";
    private static readonly string[] ResourceStatuses = ["Published", "RegistrationClosed", "Suspended",
        "Completed", "Cancelled", "Archived"];

    public sealed record PublicationChange([Required, MaxLength(24)] string Version, [Required, MaxLength(1000)] string Reason);

    [HttpGet("overview")]
    public async Task<IActionResult> Overview(CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var accounts = await (from person in db.Set<Person>()
                              join user in db.Set<ApplicationUser>() on person.Id equals user.PersonId
                              select person.Status).GroupBy(status => status)
            .ToDictionaryAsync(group => group.Key, group => group.Count(), ct);
        var institutions = await Institutions().GroupBy(row => row.Status)
            .ToDictionaryAsync(group => group.Key, group => group.Count(), ct);
        var applications = await db.Set<VerificationCase>().Where(row => row.Kind == "Institution")
            .GroupBy(row => row.Status).ToDictionaryAsync(group => group.Key, group => group.Count(), ct);
        var initiatives = await PublishedInitiatives().GroupBy(row => row.Status)
            .ToDictionaryAsync(group => group.Key, group => group.Count(), ct);
        var activities = await PublishedActivities().GroupBy(row => row.Status)
            .ToDictionaryAsync(group => group.Key, group => group.Count(), ct);
        var pendingPosts = await db.Set<Post>().CountAsync(row => row.Status == "Draft", ct);
        var openReports = await db.Set<ContentReport>().CountAsync(row => row.Status != "Resolved", ct);
        return Ok(new { accounts, institutions, applications, initiatives, activities, community = new { pendingPosts, openReports } });
    }

    [HttpGet("institutions")]
    public async Task<IActionResult> InstitutionDirectory([FromQuery] string? q, [FromQuery] string? status,
        [FromQuery] int page = 1, CancellationToken ct = default)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        q = q?.Trim();
        if (!ValidPage(q, page) || status is not (null or "Applied" or "Verified" or "Suspended" or "Closed"))
            return BadRequest("Use a valid Institution filter and page.");
        var rows = await Institutions().Where(row => (status == null || row.Status == status) &&
                (string.IsNullOrEmpty(q) || row.Name.Contains(q)))
            .OrderBy(row => row.Name).ThenBy(row => row.Id).Skip((page - 1) * PageSize).Take(PageSize + 1)
            .Select(row => new { id = row.PublicId, row.Name, row.Status, row.HeadquartersCity, row.CountryCode })
            .ToListAsync(ct);
        return Ok(new { items = rows.Take(PageSize), hasMore = rows.Count > PageSize });
    }

    [HttpGet("audit")]
    public async Task<IActionResult> Audit([FromQuery] string? kind, [FromQuery] int page = 1, CancellationToken ct = default)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        if (!ValidPage(null, page) || kind is not null && !AdminAudit.Resources.Contains(kind))
            return BadRequest("Use a valid audit filter and page.");
        var events = db.Set<AuditEvent>().AsNoTracking().Where(row => row.ActorCapacity == "Admin" &&
            AdminAudit.Resources.Contains(row.ResourceKind) && (kind == null || row.ResourceKind == kind));
        var rows = await AdminAudit.Read(db, events).Skip((page - 1) * PageSize).Take(PageSize + 1).ToListAsync(ct);
        return Ok(new { items = rows.Take(PageSize), hasMore = rows.Count > PageSize });
    }

    [HttpGet("resources/{kind}")]
    public async Task<IActionResult> Resources(string kind, [FromQuery] string? q, [FromQuery] string? status,
        [FromQuery] int page = 1, CancellationToken ct = default)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var query = ResourcesOfKind(kind);
        if (query is null) return NotFound();
        q = q?.Trim();
        if (!ValidPage(q, page) || status is not null && !ResourceStatuses.Contains(status))
            return BadRequest("Use a valid publication filter and page.");
        var rows = await query.Where(row => (status == null || row.Status == status) &&
                (string.IsNullOrEmpty(q) || row.Title.Contains(q) || row.Organizer.Contains(q)))
            .OrderByDescending(row => row.PublishedAtUtc).ThenByDescending(row => row.Id)
            .Skip((page - 1) * PageSize).Take(PageSize + 1).ToListAsync(ct);
        return Ok(new { items = rows.Take(PageSize).Select(Summary), hasMore = rows.Count > PageSize });
    }

    [HttpGet("resources/{kind}/{id:guid}")]
    public async Task<IActionResult> Resource(string kind, Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is null) return Forbid();
        var query = ResourcesOfKind(kind);
        if (query is null) return NotFound();
        var row = await query.SingleOrDefaultAsync(item => item.PublicId == id, ct);
        if (row is null) return NotFound();
        var resourceKind = kind == "initiatives" ? AdminAudit.Initiative : AdminAudit.Activity;
        var events = db.Set<AuditEvent>().AsNoTracking().Where(item => item.ResourceKind == resourceKind && item.ResourceId == row.Id);
        var history = await AdminAudit.Read(db, events).Take(50).ToListAsync(ct);
        var issues = kind == "activities" ? await db.Set<ProviderIncident>().Where(item => item.ExperienceId == row.Id)
            .GroupBy(item => item.Status).ToDictionaryAsync(group => group.Key, group => group.Count(), ct) : null;
        var restoreTo = row.Status == "Suspended" ? await PreviousPublication(resourceKind, row.Id, ct) : null;
        return Ok(new { resource = Summary(row), version = Convert.ToBase64String(row.RowVersion), row.OrganizerStatus,
            canSuspend = CanSuspend(resourceKind, row.Status), restoreTo,
            canRestore = restoreTo != null && row.OrganizerStatus == "Verified", history, issues });
    }

    [HttpPost("resources/{kind}/{id:guid}/{decision}")]
    public async Task<IActionResult> ChangePublication(string kind, Guid id, string decision, PublicationChange input, CancellationToken ct)
    {
        if (await PersonalRecords.PlatformAdminId(db, User, ct) is not { } actor) return Forbid();
        if (kind is not ("initiatives" or "activities") || decision is not ("suspend" or "restore")) return NotFound();
        if (string.IsNullOrWhiteSpace(input.Reason)) return BadRequest("Enter a reason for the publication decision.");
        await using var transaction = await db.Database.BeginTransactionAsync(ct);
        if (await AdminAudit.LockActor(db, actor, ct) is null) return Forbid();

        // The resource locks also protect publication, admissions, bookings and attendance writers.
        var initiative = kind == "initiatives" ? await InitiativeTerms.Lock(db, id).SingleOrDefaultAsync(ct) : null;
        var activity = kind == "activities" ? await bookings.Lock(id).SingleOrDefaultAsync(ct) : null;
        if (initiative is null && activity is null) return NotFound();
        var publication = await ResourcesOfKind(kind)!.SingleOrDefaultAsync(row => row.PublicId == id, ct);
        if (publication is null) return NotFound();
        var resourceKind = kind == "initiatives" ? AdminAudit.Initiative : AdminAudit.Activity;
        var resourceId = publication.Id;
        var before = publication.Status;
        if (input.Version != Convert.ToBase64String(publication.RowVersion))
            return Conflict("This resource changed. Reload it before deciding.");

        string after;
        if (decision == "suspend")
        {
            if (!CanSuspend(resourceKind, before)) return Conflict("This publication cannot be suspended in its current state.");
            after = "Suspended";
        }
        else
        {
            if (before != "Suspended" || await PreviousPublication(resourceKind, resourceId, ct) is not { } prior)
                return Conflict("No recorded publication state is available to restore.");
            if (publication.OrganizerStatus != "Verified")
                return Conflict("The owning Institution must be verified before restoring publication.");
            after = prior;
        }

        var now = PersonalRecords.Now(clock);
        var reason = input.Reason.Trim();
        if (initiative != null)
        {
            initiative.Status = after;
            await NotifyInitiative(initiative, after, now, ct);
        }
        else
        {
            activity!.Status = after;
            var active = await bookings.Active(resourceId).ToListAsync(ct);
            foreach (var booking in active)
                bookings.Notice(booking, after == "Suspended" ? "ActivitySuspended" : "ActivityRestored", now);
        }
        InitiativeWork.Audit(db, resourceKind, resourceId, actor, "Admin", decision == "suspend" ? Suspend : Restore,
            before, after, reason, now, new { id, institutionId = publication.OrganizerId });
        await db.SaveChangesAsync(ct);
        if (activity is { Status: "Published", CurrentRevisionId: not null } &&
            await db.Set<ExperienceRevision>().SingleOrDefaultAsync(row => row.Id == activity.CurrentRevisionId &&
                row.ExperienceId == activity.Id, ct) is { } terms)
            await bookings.ExpireAndReoffer(activity, terms, now, ct);
        await transaction.CommitAsync(ct);
        return Ok(new { id, status = after });
    }

    private async Task NotifyInitiative(Initiative initiative, string status, DateTime now, CancellationToken ct)
    {
        var applicants = await db.Set<InitiativeApplication>().Where(row => row.InitiativeId == initiative.Id &&
            (row.Status == "Pending" || row.Status == "Queued" || row.Status == "Offered" ||
             row.Status == "Accepted" || row.Status == "Suspended")).ToListAsync(ct);
        foreach (var row in applicants)
            db.Add(new Notification { RecipientPersonId = row.PersonId, EventPublicId = Guid.NewGuid(),
                ResourceKind = "institution.InitiativeApplication", ResourceId = row.Id,
                TemplateCode = status == "Suspended" ? "initiative.publication.suspended" : "initiative.publication.restored",
                Status = "Ready", CreatedAtUtc = now,
                ParamsJson = JsonSerializer.Serialize(new { initiative = initiative.PublicId, status }) });
    }

    private async Task<string?> PreviousPublication(string resourceKind, long id, CancellationToken ct)
    {
        var decision = await db.Set<AuditEvent>().AsNoTracking().Where(row => row.ResourceKind == resourceKind &&
            row.ResourceId == id && row.ActorCapacity == "Admin" && (row.Action == Suspend || row.Action == Restore))
            .OrderByDescending(row => row.Id).FirstOrDefaultAsync(ct);
        return decision is { Action: Suspend, BeforeStatus: { } before, AfterStatus: "Suspended" } &&
            CanSuspend(resourceKind, before) ? before : null;
    }

    private static bool CanSuspend(string resourceKind, string status) =>
        status == "Published" || resourceKind == AdminAudit.Initiative && status == "RegistrationClosed";

    private static bool ValidPage(string? query, int page) => query?.Length is not > 200 && page is >= 1 and <= 10000;

    private IQueryable<Organization> Institutions() =>
        db.Set<Organization>().AsNoTracking().Where(row => row.Kind == "Institution");

    private IQueryable<Publication> PublishedInitiatives() =>
        from item in db.Set<Initiative>().AsNoTracking()
        join org in Institutions() on item.InstitutionId equals org.Id
        join terms in db.Set<InitiativeRevision>() on item.CurrentRevisionId equals (long?)terms.Id
        where terms.InitiativeId == item.Id
        select new Publication { Id = item.Id, PublicId = item.PublicId, Status = item.Status, RowVersion = item.RowVersion,
            Title = terms.Title, Organizer = org.Name, OrganizerId = org.PublicId, OrganizerStatus = org.Status,
            Revision = terms.RevisionNo, PublishedAtUtc = terms.PublishedAtUtc };

    private IQueryable<Publication> PublishedActivities() =>
        from item in db.Set<Experience>().AsNoTracking()
        join org in Institutions() on item.OrganizationId equals org.Id
        join terms in db.Set<ExperienceRevision>() on item.CurrentRevisionId equals (long?)terms.Id
        where terms.ExperienceId == item.Id
        select new Publication { Id = item.Id, PublicId = item.PublicId, Status = item.Status, RowVersion = item.RowVersion,
            Title = terms.Title, Organizer = org.Name, OrganizerId = org.PublicId, OrganizerStatus = org.Status,
            Revision = terms.RevisionNo, PublishedAtUtc = terms.PublishedAtUtc };

    private IQueryable<Publication>? ResourcesOfKind(string kind) => kind switch
    {
        "initiatives" => PublishedInitiatives(),
        "activities" => PublishedActivities(),
        _ => null
    };

    private static object Summary(Publication row) => new { id = row.PublicId, row.Title, row.Status, row.Organizer,
        row.OrganizerId, row.Revision, publishedAtUtc = DateTime.SpecifyKind(row.PublishedAtUtc, DateTimeKind.Utc) };

    private sealed class Publication
    {
        public long Id { get; init; }
        public Guid PublicId { get; init; }
        public required string Title { get; init; }
        public required string Status { get; init; }
        public required byte[] RowVersion { get; init; }
        public required string Organizer { get; init; }
        public Guid OrganizerId { get; init; }
        public required string OrganizerStatus { get; init; }
        public int Revision { get; init; }
        public DateTime PublishedAtUtc { get; init; }
    }
}
