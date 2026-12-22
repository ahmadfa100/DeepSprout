export function emptyIllustration(subject, {lazy = true} = {}) {
  return `<img class="empty-illustration" src="/assets/empty-states/${encodeURIComponent(subject)}.webp" alt="" width="768" height="512" decoding="async"${lazy ? ' loading="lazy"' : ''}>`;
}
