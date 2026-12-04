import {addSeconds} from './observation.js';

// Disposable server verification keeps new observations apart from the local demo journal.
export function recordVerification(server, period, config, domain, seconds) {
  if (!server?.confirmed || server.suspended) return;
  const key = JSON.stringify([period.key, config.domains]);
  let scope = server.drafts[key];
  if (!scope) {
    // Stop accepting new scopes if disconnected. Keep every draft and in-flight batch for retry.
    if (Object.keys(server.drafts).length >= 62) { server.capacityReached = true; return; }
    scope = server.drafts[key] = {localDate:period.day,timeZone:period.timezone,sites:config.domains,seconds:{}};
  }
  scope.seconds[domain] = addSeconds(scope.seconds[domain] || 0, seconds);
}

export function nextVerificationBatch(server) {
  if (server.pending) return server.pending;
  for (const [key, scope] of Object.entries(server.drafts)) {
    const siteSeconds = Object.fromEntries(Object.entries(scope.seconds)
      .map(([site, seconds]) => [site, Math.floor(seconds)]).filter(([, seconds]) => seconds > 0));
    const coverageSeconds = Object.values(siteSeconds).reduce((sum, seconds) => sum + seconds, 0);
    if (!coverageSeconds) {
      if (scope.localDate !== server.localDate) delete server.drafts[key];
      continue;
    }
    for (const [site, seconds] of Object.entries(siteSeconds)) scope.seconds[site] = addSeconds(scope.seconds[site], -seconds);
    server.pending = {sequence:server.sequence + 1,localDate:scope.localDate,timeZone:scope.timeZone,
      sites:scope.sites,siteSeconds,coverageSeconds};
    return server.pending;
  }
  return null;
}
