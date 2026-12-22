// DeepSprout billing pages. The browser never decides whether a payment succeeded: it only shows prices the
// server rendered and asks the server for the state that Stripe's signed webhook or JoPACC verification recorded.

// ---- Premium: monthly / yearly switch, without reloading -----------------------------------------------
const pricing = document.querySelector('[data-pricing]');
if (pricing) {
  const choices = [...pricing.querySelectorAll('[data-interval-choice]')];
  choices.forEach(choice => choice.addEventListener('click', event => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();

    const interval = choice.dataset.intervalChoice;
    const annual = interval === 'annual';
    pricing.dataset.interval = interval;
    choices.forEach(option => {
      if (option === choice) option.setAttribute('aria-current', 'true');
      else option.removeAttribute('aria-current');
    });
    pricing.querySelectorAll('[data-annual]').forEach(node => { node.hidden = !annual; });
    pricing.querySelectorAll('[data-monthly]').forEach(node => { node.hidden = annual; });
    pricing.querySelectorAll('[data-checkout-link], [data-audience-link]').forEach(link => {
      const url = new URL(link.href);
      url.searchParams.set('interval', interval);
      link.href = url.pathname + url.search + url.hash;
    });

    const url = new URL(location.href);
    url.searchParams.set('interval', interval);
    history.replaceState(null, '', url);
  }));

  const art = pricing.querySelector('.premium-azm-art');
  if (art && 'IntersectionObserver' in window) {
    const observer = new IntersectionObserver(entries => {
      if (!entries.some(entry => entry.intersectionRatio >= .4)) return;
      art.classList.add('is-twinkling');
      observer.disconnect();
    }, { threshold: .4 });
    observer.observe(art);
  }
}

// ---- Checkout review: the summary follows the chosen payment method (amounts come from the server) --------
const checkout = document.querySelector('[data-checkout-form]');
if (checkout) {
  const total = checkout.querySelector('[data-total]');
  const renewal = checkout.querySelector('[data-renewal]');
  const submit = checkout.querySelector('[data-submit-label]');
  const note = checkout.querySelector('[data-cliq-note]');
  const update = () => {
    const chosen = checkout.querySelector('input[name="method"]:checked');
    if (!chosen) return;
    const cliq = chosen.value === 'cliq';
    total.textContent = cliq ? total.dataset.jod : total.dataset.usd;
    renewal.textContent = cliq ? 'Manual' : 'Automatic';
    submit.firstChild.textContent = chosen.dataset.methodLabel + ' ';
    if (note) note.hidden = !cliq;
  };
  checkout.querySelectorAll('input[name="method"]').forEach(input => input.addEventListener('change', update));
  checkout.querySelector('[data-organization-choice]')?.addEventListener('change', event => {
    const url = new URL(location.href);
    url.searchParams.set('organization', event.target.value);
    location.assign(url.pathname + url.search);
  });
  update();
}

// ---- Stripe return: poll the verified status for up to 90 seconds, then offer "Check again" ----------------
const card = document.querySelector('[data-status-url]');
if (card && card.dataset.statusUrl) {
  const message = card.querySelector('[data-status-message]');
  const help = card.querySelector('[data-status-help]');
  const started = Date.now();
  const poll = async () => {
    try {
      const response = await fetch(card.dataset.statusUrl, { headers: { Accept: 'application/json' }, cache: 'no-store' });
      if (response.ok) {
        const { state } = await response.json();
        if (state !== card.dataset.state) { location.reload(); return; }
      }
    } catch { /* offline for a moment: keep waiting */ }
    if (Date.now() - started < 90000) {
      message.textContent = 'Waiting for Stripe to confirm the payment…';
      setTimeout(poll, 3000);
    } else {
      message.textContent = 'We’re still confirming your payment.';
      help.hidden = false;
    }
  };
  setTimeout(poll, 1500);
}
document.querySelector('[data-check-again]')?.addEventListener('click', event => {
  event.preventDefault();
  location.reload();
});

// ---- JoPACC payment: ask the server to verify with JoPACC every 10 seconds for two minutes ------------------
const payment = document.querySelector('[data-verify-url]');
if (payment && payment.dataset.verifyUrl) {
  const message = payment.querySelector('[data-verify-message]');
  const token = payment.querySelector('input[name="__RequestVerificationToken"]')?.value;
  const started = Date.now();
  const verify = async () => {
    try {
      const response = await fetch(payment.dataset.verifyUrl, {
        method: 'POST', cache: 'no-store',
        headers: { Accept: 'application/json', RequestVerificationToken: token }
      });
      if (response.ok) {
        const { status } = await response.json();
        if (status !== payment.dataset.paymentStatus) { location.reload(); return; }
      }
    } catch { /* keep waiting */ }
    if (Date.now() - started < 120000) {
      message.textContent = 'Checking with JoPACC… The plan starts only after a verified final result.';
      setTimeout(verify, 10000);
    } else {
      message.textContent = 'No final result from JoPACC yet. You can check again later or cancel this payment.';
    }
  };
  setTimeout(verify, 3000);
}

// ---- Forms that call a payment provider are sent once -----------------------------------------------------
document.querySelectorAll('form[data-once]').forEach(form => form.addEventListener('submit', event => {
  if (form.dataset.sent === 'true') { event.preventDefault(); return; }
  form.dataset.sent = 'true';
  const button = form.querySelector('button[type="submit"]');
  button.setAttribute('aria-busy', 'true');
  // Disable after the submission has started so the browser still sends the form.
  setTimeout(() => { button.disabled = true; });
}));
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  document.querySelectorAll('form[data-once]').forEach(form => {
    delete form.dataset.sent;
    const button = form.querySelector('button[type="submit"]');
    button.disabled = false;
    button.removeAttribute('aria-busy');
  });
});

// ---- Cancellation confirmation dialog ---------------------------------------------------------------------
document.querySelectorAll('[data-open-dialog]').forEach(button => button.addEventListener('click', () => {
  document.getElementById(button.dataset.openDialog)?.showModal();
}));
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.querySelector('[data-close-dialog]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
});
