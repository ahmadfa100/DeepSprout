using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

[ApiController]
[Authorize]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
[Route("api/notifications")]
public sealed class NotificationsController(DeepSproutV5DbContext db, TimeProvider clock) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> List([FromQuery] int page = 1, [FromQuery] int pageSize = 20, CancellationToken ct = default)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        if (page is < 1 or > 10000 || pageSize is < 1 or > 20) return BadRequest("Choose a valid notification page.");
        var rows = await Owned(person).AsNoTracking().OrderByDescending(row => row.CreatedAtUtc).ThenByDescending(row => row.Id)
            .Skip((page - 1) * pageSize).Take(pageSize + 1).ToListAsync(ct);
        return Ok(new { items = rows.Take(pageSize).Select(View), hasMore = rows.Count > pageSize,
            unread = await Owned(person).CountAsync(row => row.Status == "Ready", ct) });
    }

    [HttpGet("unread")]
    public async Task<IActionResult> Unread(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        return Ok(new { unread = await Owned(person).CountAsync(row => row.Status == "Ready", ct) });
    }

    [HttpGet("{id:guid}")]
    public async Task<IActionResult> Detail(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        var row = await Owned(person).AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == id, ct);
        if (row is null) return NotFound();
        return Ok(new { notification = View(row), link = await RelatedRecord(row, person, ct) });
    }

    [HttpGet("{id:guid}/open")]
    public async Task<IActionResult> Open(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        var row = await Owned(person).AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == id, ct);
        if (row is null || await RelatedRecord(row, person, ct) is not { } link)
            return NotFound("The related record is unavailable.");
        return LocalRedirect(link);
    }

    [HttpPost("{id:guid}/read")]
    public async Task<IActionResult> Read(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        var selected = Owned(person).Where(row => row.PublicId == id);
        if (await MarkRead(selected, ct) == 0 && !await selected.AnyAsync(ct)) return NotFound();
        return NoContent();
    }

    [HttpPost("read-all")]
    public async Task<IActionResult> ReadAll(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        return Ok(new { marked = await MarkRead(Owned(person), ct) });
    }

    private IQueryable<Notification> Owned(long person) => db.Set<Notification>().Where(row => row.RecipientPersonId == person &&
        (row.Status == "Ready" || row.Status == "Read"));

    private Task<string?> RelatedRecord(Notification row, long person, CancellationToken ct) =>
        InAppNotifications.Link(db, row, person, User.HasClaim(PersonalRecords.IndividualClaim, "true"), PersonalRecords.Now(clock), ct);

    private Task<int> MarkRead(IQueryable<Notification> rows, CancellationToken ct)
    {
        var now = PersonalRecords.Now(clock);
        return rows.Where(row => row.Status == "Ready").ExecuteUpdateAsync(setters => setters
            .SetProperty(row => row.Status, "Read").SetProperty(row => row.ReadAtUtc, now), ct);
    }

    private static object View(Notification row)
    {
        var message = InAppNotifications.Describe(row);
        return new { id = row.PublicId, message.Title, message.Text, message.Context, row.Status,
            createdAtUtc = DateTime.SpecifyKind(row.CreatedAtUtc, DateTimeKind.Utc),
            readAtUtc = row.ReadAtUtc is { } read ? DateTime.SpecifyKind(read, DateTimeKind.Utc) : (DateTime?)null };
    }
}
