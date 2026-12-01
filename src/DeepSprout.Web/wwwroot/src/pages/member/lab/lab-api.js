/** Private Lab records for the signed-in Individual pages. */
(() => {
  const root = '/api/lab';
  const isLive = account => document.body.dataset.labSource === 'server' || Boolean(account?.serverAuthenticated());

  async function request(path = '', input, token, keepalive = false) {
    const response = await fetch(root + path, input === undefined ? { cache: 'no-store' } : {
      method: 'POST', keepalive, headers: { 'Content-Type': 'application/json', RequestVerificationToken: token },
      body: JSON.stringify(input)
    });
    if (!response.ok) {
      const error = await response.json().catch(() => null);
      throw new Error(error?.message || (response.status === 401 || response.status === 403
        ? 'Sign in with your Individual account to open saved Lab records.' : 'Your Lab request could not be completed. Try again.'));
    }
    return response.json();
  }

  const kind = result => result.kind === 'Official' ? 'Historical official' : result.kind;
  const version = result => `Version ${result.instrument.versionNo} · ${result.instrument.protocolVersion} · scoring ${result.scoringVersion || 'unrecorded'}`;
  const evidence = result => ({
    SelfReported: 'Self-reported habits',
    BrowserObserved: 'Browser-observed responses and timing',
    Comprehension: 'Scored comprehension · browser-observed reading time'
  })[result?.score?.evidence] || 'Historical record';

  const summary = result => {
    if (!result?.score?.evidence || result.score.evidence === 'Historical') {
      const recorded = (result?.score?.metrics || []).map(row => ({ label: row.metric, value: row.value }));
      if (result?.status === 'Valid' && result.primaryScore != null) recorded.unshift({ label: 'Recorded result', value: result.primaryScore });
      return recorded;
    }
    const metrics = Object.fromEntries((result.score.metrics || []).map(row => [row.metric, row.value]));
    const rows = [];
    const add = (label, value) => rows.push({ label, value });
    switch (result.score.evidence) {
      case 'SelfReported':
        add('Items answered', metrics.itemsAnswered);
        add('Rated “often” or more', `${metrics.oftenOrMore} of ${metrics.itemsAnswered}`);
        break;
      case 'Comprehension':
        add('Questions correct', `${metrics.questionsCorrect} of ${metrics.questionsTotal}`);
        if (metrics.readingSeconds != null) add('Browser reading time', `${metrics.readingSeconds} s`);
        break;
      case 'BrowserObserved':
        const inhibition = result.assessment === 'inhibitory-control';
        add(inhibition ? 'Correct responses' : 'Targets detected', `${metrics.hits} of ${metrics.targets}`);
        add(inhibition ? 'Missed go signals' : 'Missed targets', metrics.omissions);
        if (inhibition) add('Responded on a hold signal', metrics.holdSignals
          ? `${metrics.commissions} of ${metrics.holdSignals}` : 'No hold signals presented');
        add('Early responses', metrics.earlyResponses);
        if (metrics.meanReactionMs != null) add('Average browser reaction time', `${metrics.meanReactionMs} ms`);
        if (metrics.reactionSpreadMs != null) add('Browser reaction time spread', `±${metrics.reactionSpreadMs} ms`);
        break;
    }
    return rows;
  };

  const status = result => ({
    Interrupted: 'Interrupted · no result', ExcessEarlyResponses: 'Invalid · too many early responses',
    NoHoldSignals: 'Invalid · no hold signals presented', Abandoned: 'Abandoned · no result'
  })[result.validityCode] || result.status;

  window.DeepSproutLab = { isLive, request, kind, evidence, summary, version, status };
})();
