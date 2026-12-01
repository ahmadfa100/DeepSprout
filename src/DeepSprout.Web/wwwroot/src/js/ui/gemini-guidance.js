(() => {
  function mount(host, guidance) {
    if (!host) return;
    host.querySelector('[data-gemini-guidance]')?.remove();
    if (!guidance?.nextAction) return;
    const panel = document.createElement('div');
    panel.dataset.geminiGuidance = '';
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const explanation = document.createElement('p');
    if (!guidance.geminiAvailable) {
      status.textContent = 'Gemini is unavailable here. Rule-based guidance is available.';
      panel.append(status);
      host.append(panel);
      return;
    }

    const button = label => {
      const element = document.createElement('button');
      element.type = 'button';
      element.className = 'ds-btn';
      element.dataset.size = 'sm';
      element.dataset.variant = 'secondary';
      element.textContent = label;
      return element;
    };
    const open = button('Explain with Gemini');
    const confirm = button('Send one request to Google Gemini');
    const cancel = button('Cancel');
    const notice = document.createElement('div');
    notice.hidden = true;
    const disclosure = document.createElement('p');
    disclosure.textContent = 'Google Gemini generates this optional explanation. DeepSprout sends only the recommendation type, reason category, source category, and language. Account identity, raw Recovery details, and private records stay in DeepSprout. Google processes those categories under its API terms. Free-tier API content may be used to improve Google products. You can keep using rule-based guidance.';
    const terms = document.createElement('a');
    terms.href = 'https://aistudio.google.com/docs/terms';
    terms.textContent = 'Google Gemini API terms';
    terms.target = '_blank';
    terms.rel = 'noopener noreferrer';
    notice.append(disclosure, terms, document.createTextNode(' '), confirm, document.createTextNode(' '), cancel);
    panel.append(open, notice, status, explanation);
    host.append(panel);

    open.setAttribute('aria-expanded', 'false');
    open.onclick = () => {
      notice.hidden = false;
      open.setAttribute('aria-expanded', 'true');
      confirm.focus();
    };
    function closeNotice() {
      notice.hidden = true;
      open.setAttribute('aria-expanded', 'false');
      open.focus();
    }
    cancel.onclick = closeNotice;
    confirm.onclick = async () => {
      closeNotice();
      open.disabled = true;
      status.textContent = 'Requesting a Gemini explanation…';
      explanation.textContent = '';
      try {
        const setup = await window.DeepSproutAccount.quickSetup();
        const response = await fetch('/api/guidance/gemini-explanation', {
          method: 'POST',
          cache: 'no-store',
          headers: {'Content-Type': 'application/json', RequestVerificationToken: setup.requestToken},
          body: JSON.stringify({consent: true})
        });
        if (!response.ok) throw new Error();
        const result = await response.json();
        const current = result.nextAction;
        const original = guidance.nextAction;
        if (!current || ['type', 'title', 'label', 'href', 'reason', 'source'].some(key => current[key] !== original[key])) {
          status.textContent = 'Your next action changed. Reload to see the latest guidance.';
        } else if (result.wordingSource === 'Gemini-assisted explanation' && typeof result.explanation === 'string') {
          status.textContent = result.wordingSource;
          explanation.textContent = result.explanation;
        } else {
          status.textContent = result.message || 'Gemini is unavailable. Rule-based guidance is shown.';
        }
      } catch {
        status.textContent = 'Gemini is unavailable. Rule-based guidance is shown.';
      } finally {
        open.disabled = false;
      }
    };
  }

  window.DeepSproutGemini = {mount};
})();
