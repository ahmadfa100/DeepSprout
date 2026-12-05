using Microsoft.Extensions.Caching.Memory;
using Microsoft.Extensions.Primitives;

namespace DeepSprout.Web.Services;

// Drafts contain private validated bytes for a short time and never create a database row.
public sealed class InstitutionDocumentDrafts(IConfiguration configuration, TimeProvider clock) : IDisposable
{
    private readonly MemoryCache uploads = new(new MemoryCacheOptions { SizeLimit = 64 * 1024 * 1024 });
    private readonly TimeSpan lifetime = TimeSpan.FromSeconds(Math.Clamp(
        configuration.GetValue("InstitutionEvidence:ValidationLifetimeSeconds", 1200), 1, 1800));
    private readonly object gate = new();
    private readonly SemaphoreSlim validationSlots = new(3);
    private readonly HashSet<Key> saving = [];

    internal readonly record struct Key(long Owner, Guid RequestId, Guid? ApplicationId);
    internal sealed record Upload(Guid Token, DateTimeOffset ExpiresAt, InstitutionEvidence.ValidatedDocument? Document,
        long? SavedFileId = null);

    internal Upload? Begin(Key key)
    {
        lock (gate)
        {
            if (saving.Contains(key)) return null;
            var pending = new Upload(Guid.NewGuid(), clock.GetUtcNow() + lifetime, null);
            Put(key, pending);
            return pending;
        }
    }

    internal Task<bool> TryStartValidation(CancellationToken ct) => validationSlots.WaitAsync(0, ct);
    internal void EndValidation() => validationSlots.Release();

    internal bool Accept(Key key, Upload pending, InstitutionEvidence.ValidatedDocument document)
    {
        lock (gate)
        {
            if (Find(key, pending.Token) is null) return false;
            Put(key, pending with { Document = document });
            return Find(key, pending.Token) is not null;
        }
    }

    internal Upload? Find(Key key, Guid token) =>
        uploads.TryGetValue<Upload>(key, out var item) && item?.Token == token && item.ExpiresAt > clock.GetUtcNow()
            ? item : null;

    internal Submission? Claim(Key key, Upload upload)
    {
        lock (gate)
            return Find(key, upload.Token) == upload && saving.Add(key) ? new Submission(this, key) : null;
    }

    internal void Finish(Key key, Upload upload, long fileId)
    {
        lock (gate)
        {
            if (Find(key, upload.Token) is not null)
                Put(key, upload with { Document = null, SavedFileId = fileId });
        }
    }

    private void Put(Key key, Upload upload)
    {
        var remaining = upload.ExpiresAt - clock.GetUtcNow();
        if (remaining <= TimeSpan.Zero) return;
        var expiry = new CancellationTokenSource(remaining);
        uploads.Set(key, upload, new MemoryCacheEntryOptions
        {
            AbsoluteExpiration = upload.ExpiresAt,
            Size = 512 + (upload.Document?.Bytes?.Length ?? 0)
        }.AddExpirationToken(new CancellationChangeToken(expiry.Token))
            .RegisterPostEvictionCallback((_, _, _, _) => expiry.Dispose()));
    }

    public void Dispose()
    {
        uploads.Compact(1);
        uploads.Dispose();
        validationSlots.Dispose();
    }

    internal sealed class Submission(InstitutionDocumentDrafts drafts, Key key) : IDisposable
    {
        public void Dispose()
        {
            lock (drafts.gate) drafts.saving.Remove(key);
        }
    }
}
