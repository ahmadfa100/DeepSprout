using System.Net;
using System.Security.Cryptography;
using System.Text.Json;
using DeepSprout.Domain.V5;
using DeepSprout.Infrastructure.V5;
using Microsoft.AspNetCore.DataProtection;
using Microsoft.AspNetCore.WebUtilities;
using Microsoft.EntityFrameworkCore;

namespace DeepSprout.Web.Services;

internal static class StaffInvitationMail
{
    internal const string EventType = "Workflow.StaffInvitation";
    internal const string Path = "/account/staff-invitation";
    private const string KeyPrefix = "staff-invitation:";
    private sealed record Payload(long Appointment, string Recipient, string? ProtectedToken);

    internal static void Queue(DeepSproutV5DbContext db, IDataProtectionProvider protection,
        StaffAppointment appointment, string recipient, string token, DateTime now)
    {
        db.Add(new OutboxMessage
        {
            EventPublicId = Guid.NewGuid(), EventType = EventType, Channel = "Email", Status = "Pending",
            DedupKey = KeyPrefix + appointment.Id, OccurredAtUtc = now, CreatedAtUtc = now, NextAttemptAtUtc = now,
            PayloadJson = JsonSerializer.Serialize(new Payload(appointment.Id, recipient,
                protection.CreateProtector(EventType).Protect(token)), InitiativeWork.Json)
        });
    }

    internal static async Task<Dictionary<string, OutboxMessage>> Latest(DeepSproutV5DbContext db,
        IEnumerable<long> ids, CancellationToken ct)
    {
        var keys = ids.Select(id => KeyPrefix + id).ToArray();
        return await db.Set<OutboxMessage>().AsNoTracking().Where(row => row.EventType == EventType && keys.Contains(row.DedupKey))
            .GroupBy(row => row.DedupKey).Select(group => group.OrderByDescending(row => row.Id).First())
            .ToDictionaryAsync(row => row.DedupKey, ct);
    }

    internal static object? Delivery(StaffAppointment appointment, IReadOnlyDictionary<string, OutboxMessage>? messages)
    {
        if (messages?.GetValueOrDefault(KeyPrefix + appointment.Id) is not { } row) return null;
        return new
        {
            status = row.Status == "Delivered" ? "Sent" : row.Status == "DeadLetter" ? "Failed" : "Queued",
            sentAtUtc = row.DeliveredAtUtc,
            detail = row.LastError
        };
    }

    internal static string Recipient(OutboxMessage? message, string fallback) =>
        InitiativeWork.Read<Payload>(message?.PayloadJson)?.Recipient ?? fallback;

    internal static Task<int> RecentDeliveries(DeepSproutV5DbContext db, long appointment, DateTime now, CancellationToken ct) =>
        db.Set<OutboxMessage>().CountAsync(row => row.EventType == EventType && row.DedupKey == KeyPrefix + appointment &&
            row.CreatedAtUtc > now.AddHours(-1), ct);

    internal static void ForgetToken(OutboxMessage message)
    {
        if (InitiativeWork.Read<Payload>(message.PayloadJson) is { } payload)
            message.PayloadJson = JsonSerializer.Serialize(payload with { ProtectedToken = null }, InitiativeWork.Json);
    }

    internal static byte[]? Hash(string? token)
    {
        if (token?.Length != 43) return null;
        try
        {
            var bytes = WebEncoders.Base64UrlDecode(token);
            return bytes.Length == 32 && WebEncoders.Base64UrlEncode(bytes) == token ? SHA256.HashData(bytes) : null;
        }
        catch (FormatException) { return null; }
    }

    internal static async Task Send(DeepSproutV5DbContext db, IDataProtectionProvider protection, VerificationEmail mail,
        OutboxMessage message, DateTime now, CancellationToken ct)
    {
        var payload = InitiativeWork.Read<Payload>(message.PayloadJson);
        var invite = payload is null ? null : await db.StaffAppointment.AsNoTracking()
            .SingleOrDefaultAsync(row => row.Id == payload.Appointment, ct);
        string? token = null;
        if (payload?.ProtectedToken is not null)
        {
            try { token = protection.CreateProtector(EventType).Unprotect(payload.ProtectedToken); }
            catch (CryptographicException) { }
        }
        if (invite is not { Status: "Pending" } || invite.ExpiresAtUtc <= now ||
            Hash(token) is not { } hash || invite.TokenHash is null ||
            !CryptographicOperations.FixedTimeEquals(hash, invite.TokenHash))
        {
            message.Status = "DeadLetter";
            message.LastError = "Invitation is expired, withdrawn or replaced.";
            return;
        }
        var initiative = invite.InitiativeId is long initiativeId
            ? await db.Initiative.AsNoTracking().SingleOrDefaultAsync(row => row.Id == initiativeId, ct) : null;
        var activity = invite.ExperienceId is long activityId
            ? await db.Experience.AsNoTracking().SingleOrDefaultAsync(row => row.Id == activityId, ct) : null;
        var institution = await db.Organization.AsNoTracking()
            .Where(row => row.Id == (initiative != null ? initiative.InstitutionId : activity!.OrganizationId))
            .Select(row => row.Name).SingleAsync(ct);
        var scope = initiative is not null
            ? await db.InitiativeRevision.Where(row => row.Id == initiative.CurrentRevisionId).Select(row => row.Title).SingleOrDefaultAsync(ct)
                ?? InitiativeTerms.Read(initiative.DraftJson)?.Title ?? "Initiative"
            : await db.ExperienceRevision.Where(row => row.Id == activity!.CurrentRevisionId).Select(row => row.Title).SingleAsync(ct);
        var inviter = await db.Person.Where(row => row.Id == invite.InvitedByPersonId).Select(row => row.DisplayName).SingleAsync(ct);
        var link = mail.WorkflowLink($"{Path}/{invite.PublicId}#token={token}");
        var role = invite.Role == "Coach" ? "Guide assigned groups and support their practice." :
            "Support the assigned activity and verify attendance where authorized.";
        var expiry = $"{invite.ExpiresAtUtc:dd MMM yyyy, HH:mm} UTC";
        var summary = $"{inviter} invited you to join {institution} as a {invite.Role} for {scope}.";
        var plain = $"Welcome to DeepSprout\n\n{summary}\n{role}\n\nAccept Invitation\n{link}\n\n" +
            $"This invitation expires {expiry}. If you weren't expecting it, you can ignore this email.";
        var html = $"""
            <div style="background:#f7f8f2;padding:24px;font:16px Arial,sans-serif;color:#173c33">
              <div style="max-width:520px;margin:auto;background:#fffefa;padding:28px;border-radius:18px">
                <p style="font-weight:bold;color:#305b48">DeepSprout</p><h1>Welcome to DeepSprout</h1>
                <p>{WebUtility.HtmlEncode(summary)}</p><p>{role}</p>
                <p><a href="{WebUtility.HtmlEncode(link)}" style="display:inline-block;padding:12px 20px;background:#305b48;color:white;border-radius:8px">Accept Invitation</a></p>
                <p>This invitation expires {expiry}.</p>
                <p>If you weren't expecting it, you can ignore this email.</p>
              </div>
            </div>
            """;
        message.Attempts++;
        var outcome = link is null ? VerificationEmail.Outcome.Transient : await mail.Deliver(payload!.Recipient,
            "Your DeepSprout staff invitation", plain, ct, message.EventPublicId, html);
        if (outcome == VerificationEmail.Outcome.Sent)
        {
            message.Status = "Delivered";
            message.DeliveredAtUtc = now;
            message.LastError = null;
        }
        else
        {
            message.LastError = outcome == VerificationEmail.Outcome.Permanent ? "The email server permanently refused this address." :
                mail.IsConfigured ? "Email server did not accept the message." : "Email delivery is unavailable.";
            if (outcome == VerificationEmail.Outcome.Permanent || message.Attempts >= 8) message.Status = "DeadLetter";
            else message.NextAttemptAtUtc = now.AddMinutes(Math.Min(360, 2 << (message.Attempts - 1)));
        }
    }
}
