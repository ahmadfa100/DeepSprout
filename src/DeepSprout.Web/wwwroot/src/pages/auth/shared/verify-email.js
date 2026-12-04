// Confirmation link: the proof lives in the URL fragment and is submitted with an antiforgery-protected POST.
const form = document.querySelector('[data-email-confirmation]');
if (form) {
  const proof = new URLSearchParams(location.hash.slice(1));
  history.replaceState(history.state, '', location.pathname);
  const user = proof.get('user');
  const token = proof.get('token');
  if (user && token) {
    form.elements.userId.value = user;
    form.elements.token.value = token;
    form.hidden = false;
  } else {
    document.querySelector('[data-email-link-missing]').hidden = false;
  }
}

// Show a loading state on every server form and prevent double submission.
document.querySelectorAll('[data-busy-form]').forEach(busyForm => {
  busyForm.addEventListener('submit', event => {
    const button = busyForm.querySelector('[data-busy-label]');
    if (!button || button.disabled) { event.preventDefault(); return; }
    if (!busyForm.checkValidity()) {
      event.preventDefault();
      const error = busyForm.querySelector('.field-error');
      if (error) error.textContent = 'Enter the 6-digit code from the email.';
      busyForm.querySelector('input:invalid')?.focus();
      return;
    }
    button.textContent = button.dataset.busyLabel;
    button.setAttribute('aria-busy', 'true');
    // Disable after the browser has captured the submission.
    setTimeout(() => { button.disabled = true; });
  });
});

// Accept pasted codes such as "123 456" and keep only digits.
const code = document.getElementById('verification-code');
if (code) {
  code.addEventListener('input', () => {
    code.value = code.value.replace(/\D/g, '').slice(0, 6);
    code.setAttribute('aria-invalid', 'false');
  });
  code.focus();
}

// The server enforces the resend cooldown; this shows it.
const resend = document.querySelector('[data-cooldown]');
let remaining = Number(resend?.dataset.cooldown || 0);
if (resend && remaining > 0) {
  const label = resend.textContent.trim();
  resend.disabled = true;
  const tick = () => {
    if (remaining <= 0) { resend.disabled = false; resend.textContent = label; return; }
    resend.textContent = `${label} in ${remaining}s`;
    remaining -= 1;
    setTimeout(tick, 1000);
  };
  tick();
}
