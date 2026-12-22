using DeepSprout.Infrastructure.V5;
using DeepSprout.Web.Services;
using Microsoft.AspNetCore.Authorization;
using Microsoft.AspNetCore.Mvc;

namespace DeepSprout.Web.Controllers;

/// <summary>
/// Read-only: the signed-in person's own plan limits, so pages can explain a limit before the server refuses.
/// The server still checks every action itself; this endpoint changes nothing and never exposes other people's data.
/// There is deliberately no endpoint that changes Subscriptions:EnforcementEnabled.
/// </summary>
[ApiController]
[Authorize]
[Route("api/entitlements")]
[ResponseCache(NoStore = true, Location = ResponseCacheLocation.None)]
public sealed class EntitlementsController(DeepSproutV5DbContext db, Entitlements entitlements) : ControllerBase
{
    [HttpGet]
    public async Task<IActionResult> Read(CancellationToken ct)
    {
        if (await PersonalRecords.PersonId(db, User, ct) is not long personId) return Unauthorized();
        var personal = await entitlements.PersonalLimits(personId, ct);
        return Ok(new
        {
            enforcementEnabled = entitlements.EnforcementEnabled,
            personal = new
            {
                plan = personal.Name,
                personal.ExtraPracticesPerWeek, personal.ShieldSites, personal.AzmRequestsPerMonth,
                personal.AzmVoiceMinutesPerMonth, personal.ActiveReminders, personal.SmartAutomations,
                personal.AdvancedRoutine, personal.HistoricalInsights
            }
        });
    }
}
