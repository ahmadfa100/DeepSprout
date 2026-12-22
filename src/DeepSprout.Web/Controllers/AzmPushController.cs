using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Models;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.RateLimiting;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Controllers;

// Web Push devices of the signed-in person (ops.PushSubscription). A browser can only register itself after
// the person allows notifications in that browser. Endpoints and keys are never returned to the browser.
[ApiController]
[Authorize]
[Route("api/azm/push")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class AzmPushController(DeepSproutV5DbContext db, AzmPush push, TimeProvider clock) : ControllerBase
{
    private const int MaxDevices = 10;

    [HttpGet("key")]
    public async Task<IActionResult> Key(CancellationToken ct)
    {
        var configured = push.Configured && await AzmPush.StorageAvailable(db, ct);
        return Ok(new { configured, publicKey = configured ? push.PublicKey : null });
    }

    [HttpGet("devices")]
    public async Task<IActionResult> Devices(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        if (!await AzmPush.StorageAvailable(db, ct)) return Ok(new { configured = false, items = Array.Empty<AzmPushDevice>() });
        return Ok(new { configured = push.Configured, items = await Active(person).OrderBy(row => row.CreatedAtUtc)
            .Select(row => new AzmPushDevice(row.PublicId, row.DeviceLabel, row.CreatedAtUtc, row.LastSuccessAtUtc, false))
            .ToListAsync(ct) });
    }

    // Is this browser's subscription registered for the signed-in person? (Another person may have signed in here.)
    [HttpPost("check")]
    [RequestSizeLimit(2_000)]
    public async Task<IActionResult> Check(AzmPushEndpointInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        if (!await AzmPush.StorageAvailable(db, ct)) return PushUnavailable();
        var device = await Active(person).Where(row => row.Endpoint == input.Endpoint)
            .Select(row => (Guid?)row.PublicId).SingleOrDefaultAsync(ct);
        return Ok(new { mine = device is not null, id = device });
    }

    [HttpPost("subscriptions")]
    [EnableRateLimiting("azm")]
    [RequestSizeLimit(2_000)]
    public async Task<IActionResult> Subscribe(AzmPushSubscriptionInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        if (!push.Configured || !await AzmPush.StorageAvailable(db, ct)) return PushUnavailable();
        if (!AzmPush.ValidEndpoint(input.Endpoint)) return BadRequest("This browser's push service is not supported.");
        if (!AzmPush.ValidKeys(input.Keys.P256dh, input.Keys.Auth)) return BadRequest("The browser sent an invalid subscription.");
        var now = PersonalRecords.Now(clock);
        // New devices start after the newest notification, so an old backlog is never pushed.
        var newest = await db.Set<Notification>().Where(row => row.RecipientPersonId == person)
            .MaxAsync(row => (long?)row.Id, ct) ?? 0;

        var device = await db.Set<PushSubscription>().SingleOrDefaultAsync(row => row.Endpoint == input.Endpoint, ct);
        if (device is null)
        {
            if (await Active(person).CountAsync(ct) >= MaxDevices)
                return Conflict($"Notifications are on for {MaxDevices} devices. Turn one off first.");
            device = new PushSubscription { Endpoint = input.Endpoint, PersonId = person, CreatedAtUtc = now };
            db.Add(device);
        }
        else if (device.PersonId != person || device.RevokedAtUtc is not null)
        {
            // The same browser profile now belongs to the person who is signed in (or turned notifications back on).
            device.PersonId = person;
            device.CreatedAtUtc = now;
            device.LastSuccessAtUtc = null;
        }
        else if (device.P256dh == input.Keys.P256dh && device.Auth == input.Keys.Auth)
        {
            AzmPush.RememberDevice(Response, device.PublicId);
            return Ok(new { id = device.PublicId, label = device.DeviceLabel });
        }
        device.P256dh = input.Keys.P256dh;
        device.Auth = input.Keys.Auth;
        device.DeviceLabel = AzmPush.DeviceLabel(Request.Headers.UserAgent);
        device.LastNotificationId = newest;
        device.FailureCount = 0;
        device.LastFailureAtUtc = null;
        device.RevokedAtUtc = null;
        device.RevokeReason = null;
        try
        {
            await db.SaveChangesAsync(ct);
        }
        catch (DbUpdateException)
        {
            return Conflict("This browser was registered at the same moment. Try again.");
        }
        AzmPush.RememberDevice(Response, device.PublicId);
        return Ok(new { id = device.PublicId, label = device.DeviceLabel });
    }

    // Turn notifications off for one of the person's own devices (from the device list).
    [HttpDelete("subscriptions/{id:guid}")]
    public async Task<IActionResult> Revoke(Guid id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        if (!await AzmPush.StorageAvailable(db, ct)) return PushUnavailable();
        var now = PersonalRecords.Now(clock);
        var changed = await Active(person).Where(row => row.PublicId == id).ExecuteUpdateAsync(set => set
            .SetProperty(row => row.RevokedAtUtc, now).SetProperty(row => row.RevokeReason, "Unsubscribed"), ct);
        return changed == 0 ? NotFound() : NoContent();
    }

    // This browser turns itself off: when the person switches notifications off here, or signs out.
    [HttpPost("unsubscribe")]
    [RequestSizeLimit(2_000)]
    public async Task<IActionResult> Unsubscribe(AzmPushEndpointInput input, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        if (!await AzmPush.StorageAvailable(db, ct)) return PushUnavailable();
        var reason = input.Reason == "SignedOut" ? "SignedOut" : "Unsubscribed";
        var now = PersonalRecords.Now(clock);
        await Active(person).Where(row => row.Endpoint == input.Endpoint).ExecuteUpdateAsync(set => set
            .SetProperty(row => row.RevokedAtUtc, now).SetProperty(row => row.RevokeReason, reason), ct);
        return NoContent();
    }

    // Sends a test notification through the normal path: an ops.Notification row that the push worker delivers.
    [HttpPost("test")]
    [EnableRateLimiting("azm")]
    public async Task<IActionResult> Test(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return Unauthorized();
        if (!push.Configured || !await AzmPush.StorageAvailable(db, ct)) return PushUnavailable();
        if (!await Active(person).AnyAsync(ct)) return Conflict("Turn notifications on for this device first.");
        var now = PersonalRecords.Now(clock);
        var profileId = await db.Set<IndividualProfile>().Where(row => row.PersonId == person).Select(row => (long?)row.Id).SingleOrDefaultAsync(ct);
        db.Add(new Notification
        {
            RecipientPersonId = person, EventPublicId = Guid.NewGuid(), TemplateCode = AzmPush.AzmPushTest,
            ResourceKind = AzmReminderWorker.Resource, ResourceId = profileId, Status = "Ready", CreatedAtUtc = now,
            ParamsJson = """{"title":"Test notification","text":"Notifications from DeepSprout reach this device."}"""
        });
        await db.SaveChangesAsync(ct);
        return Accepted();
    }

    // Where a tapped notification goes. The link is worked out now, for whoever is signed in, with the same
    // authorization as the notification list; a notification of another person simply opens Home.
    [HttpGet("open/{id:guid?}")]
    [AllowAnonymous]
    public async Task<IActionResult> Open(Guid? id, CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long person) return LocalRedirect("/");
        var individual = User.HasClaim(PersonalRecords.IndividualClaim, "true");
        var home = individual ? "/" : "/workspaces?partner=live#/";
        if (id is null) return LocalRedirect(home);
        var row = await db.Set<Notification>().AsNoTracking().SingleOrDefaultAsync(item => item.PublicId == id &&
            item.RecipientPersonId == person && (item.Status == "Ready" || item.Status == "Read"), ct);
        if (row is null) return LocalRedirect(home);
        var link = await InAppNotifications.Link(db, row, person, individual, PersonalRecords.Now(clock), ct);
        return LocalRedirect(link is not null && Url.IsLocalUrl(link) ? link : home);
    }

    private IActionResult PushUnavailable() =>
        StatusCode(StatusCodes.Status503ServiceUnavailable, "Push notifications are unavailable on this server.");

    private IQueryable<PushSubscription> Active(long person) =>
        db.Set<PushSubscription>().Where(row => row.PersonId == person && row.RevokedAtUtc == null);
}
