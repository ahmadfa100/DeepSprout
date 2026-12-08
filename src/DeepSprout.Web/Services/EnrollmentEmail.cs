using System.Security.Cryptography;
using DeepSprout.Infrastructure.Identity;
using Microsoft.AspNetCore.Identity;
using Microsoft.Extensions.Caching.Memory;

namespace DeepSprout.Web.Services;

public sealed class EnrollmentEmail(IMemoryCache cache, VerificationEmail mail, TimeProvider clock)
{
    private sealed class Challenge(string code, DateTimeOffset expires)
    {
        public string Code { get; } = code;
        public DateTimeOffset Expires { get; } = expires;
        public int Guesses { get; set; }
    }

    private static readonly object ChallengeLock = new();

    internal async Task<string> Send(string scope, string email, Guid browser, CancellationToken ct)
    {
        if (!mail.IsConfigured) return "Email delivery is unavailable. Try again later.";
        var now = clock.GetUtcNow();
        var code = RandomNumberGenerator.GetInt32(100_000_000).ToString("D8");
        var key = (scope, email, browser);
        var challenge = new Challenge(code, now.AddMinutes(10));
        lock (ChallengeLock)
        {
            var throttle = ("enrollment-send", email);
            if (cache.TryGetValue(throttle, out _)) return "Wait one minute before requesting another code.";
            cache.Set(throttle, true, TimeSpan.FromMinutes(1));
            cache.Set(key, challenge, TimeSpan.FromMinutes(10));
        }

        if (await mail.SendAsync(email, "DeepSprout account verification", $"Your verification code is {code}. " +
            "Enter it only on the DeepSprout page where you requested it. It expires in 10 minutes. " +
            "If you did not request this code, ignore this message.", ct))
            return "Check your email for the verification code.";

        lock (ChallengeLock)
        {
            if (cache.TryGetValue(key, out Challenge? current) && ReferenceEquals(current, challenge)) cache.Remove(key);
        }
        return "The code could not be sent. Try again in a minute.";
    }

    internal bool Verify(string scope, string email, Guid? browser, string? code)
    {
        if (browser is not Guid id) return false;
        var key = (scope, email, id);
        lock (ChallengeLock)
        {
            if (!cache.TryGetValue(key, out Challenge? challenge) || challenge is null ||
                challenge.Expires <= clock.GetUtcNow() || challenge.Guesses >= 5) return false;
            if (code is { Length: 8 } && CryptographicOperations.FixedTimeEquals(
                System.Text.Encoding.UTF8.GetBytes(code), System.Text.Encoding.UTF8.GetBytes(challenge.Code))) return true;
            challenge.Guesses++;
            return false;
        }
    }

    internal void Consume(string scope, string email, Guid? browser)
    {
        if (browser is Guid id) cache.Remove((scope, email, id));
    }

    internal static async Task<IdentityResult> Recover(UserManager<ApplicationUser> users, ApplicationUser account, string password)
    {
        // ResetPassword replaces the credential and rotates the security stamp, invalidating old sessions and codes.
        var reset = await users.ResetPasswordAsync(account, await users.GeneratePasswordResetTokenAsync(account), password);
        if (!reset.Succeeded) return reset;
        account.LockoutEnd = null;
        account.AccessFailedCount = 0;
        return await users.ConfirmEmailAsync(account, await users.GenerateEmailConfirmationTokenAsync(account));
    }
}
