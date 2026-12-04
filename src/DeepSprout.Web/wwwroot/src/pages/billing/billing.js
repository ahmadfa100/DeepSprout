// DeepSprout Plus billing pages. The browser never decides whether a payment succeeded:
// it only asks the server for the state that Stripe's signed webhook recorded.

// Checkout result: poll the verified status for up to 90 seconds, then offer "Check again".
const card = document.querySelector('[data-status-url]');
if (card) {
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

// Forms that call Stripe are sent once.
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

// Cancellation confirmation dialog.
document.querySelectorAll('[data-open-dialog]').forEach(button => button.addEventListener('click', () => {
  document.getElementById(button.dataset.openDialog)?.showModal();
}));
document.querySelectorAll('dialog').forEach(dialog => {
  dialog.querySelector('[data-close-dialog]')?.addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
});
