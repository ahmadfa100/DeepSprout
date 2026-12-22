// Reaching sign-in means nobody is signed in in this tab: Azm conversations from an earlier session are removed.
try { Object.keys(sessionStorage).filter(key => key.startsWith('deepsprout-azm-')).forEach(key => sessionStorage.removeItem(key)); } catch { /* storage off */ }
const form = document.getElementById('login-form');
const email = document.getElementById('email');
const password = document.getElementById('password');
const passwordToggle = document.querySelector('.password-toggle');

// The browser carries a deep link's fragment across an HTTP challenge. It cannot send that
// fragment in the request, so carry it in the return URL when submitting the sign-in form.
const returnField = form.elements.ReturnUrl;
if (location.hash && returnField.value) {
  const destination = new URL(returnField.value, location.origin);
  if (destination.origin === location.origin && !destination.hash) {
    destination.hash = location.hash;
    const returnUrl = destination.pathname + destination.search + destination.hash;
    document.querySelectorAll('input[name="ReturnUrl"], input[name="returnUrl"]')
      .forEach(input => { input.value = returnUrl; });
    const signup = document.querySelector('.signup-line a[href^="/register?"]');
    if (signup) {
      const url = new URL(signup.href);
      url.searchParams.set('returnUrl', returnUrl);
      signup.href = url.href;
    }
  }
}
document.getElementById('admin-demo-button')?.addEventListener('click', () => {
  try { localStorage.setItem('deepsprout-admin-demo-session', 'active'); }
  catch { sessionStorage.setItem('deepsprout-admin-demo-session', 'active'); }
  location.href = '/admin?demo=1#/dashboard';
});
const dialog = document.getElementById('auth-dialog');

const setError = (input, message) => {
  input.setAttribute('aria-invalid', String(Boolean(message)));
  document.getElementById(`${input.id}-error`).textContent = message;
};
const validate = () => {
  const value = email.value.trim();
  setError(email, !value ? 'Please enter your email address.' : email.validity.typeMismatch ? 'Please enter a valid email address.' : '');
  setError(password, password.value ? '' : 'Please enter your password.');
  const firstInvalid = form.querySelector('[aria-invalid="true"]');
  firstInvalid?.focus();
  return !firstInvalid;
};
[email, password].forEach(input => input.addEventListener('input', () => {
  if (input.getAttribute('aria-invalid') === 'true') setError(input, '');
}));
form.addEventListener('submit', event => { if (!validate()) event.preventDefault(); });
passwordToggle.addEventListener('click', () => {
  const showing = password.type === 'password';
  password.type = showing ? 'text' : 'password';
  passwordToggle.setAttribute('aria-pressed', String(showing));
  passwordToggle.setAttribute('aria-label', showing ? 'Hide password' : 'Show password');
  password.focus();
});
const openInfo = (title, message) => {
  document.getElementById('dialog-title').textContent = title;
  document.getElementById('dialog-message').textContent = message;
  dialog.showModal();
};
document.querySelector('[data-auth-action="forgot"]').addEventListener('click', () => {
  openInfo('Forgot your password?', 'Password reset is not connected yet. No email will be sent from this preview.');
});
dialog.querySelector('.dialog-close').addEventListener('click', () => dialog.close());
dialog.querySelector('.dialog-done').addEventListener('click', () => dialog.close());
dialog.addEventListener('click', event => { if (event.target === dialog) dialog.close(); });
