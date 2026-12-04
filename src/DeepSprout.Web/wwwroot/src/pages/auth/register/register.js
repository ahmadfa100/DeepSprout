import {bindChoices, pathChoiceMarkup} from './experience/entry.js';

const entry = document.getElementById('register-entry');
const formContent = document.querySelector('.register-form-content');
const choices = document.getElementById('register-choices');
const partnerUrl = document.getElementById('register-partner-link').href;
const isPartner = document.body.dataset.partner === 'true';
const openForm = !formContent.hidden;
const initialPath = isPartner || location.hash === '#partner' ? 'partner' : 'individual';

choices.innerHTML = pathChoiceMarkup({showKicker: false});
bindChoices(choices, null, {
  initial: initialPath,
  individual: () => { location.hash = 'individual'; },
  partner: () => { location.assign(partnerUrl); }
});

function showStep(moveFocus = true) {
  const isForm = isPartner || location.hash === '#individual' || (!location.hash && openForm);
  entry.hidden = isForm;
  formContent.hidden = !isForm;
  if (moveFocus) {
    const heading = isForm ? document.getElementById('register-title') : choices.querySelector('h1');
    heading.focus();
  }
}

showStep(false);
window.addEventListener('hashchange', () => showStep());
window.addEventListener('pageshow', event => { if (event.persisted) showStep(false); });

const form = document.getElementById('register-form');
const nameInput = document.getElementById('full-name');
const email = document.getElementById('email');
const password = document.getElementById('password');
const confirmation = document.getElementById('confirm-password');
const terms = document.getElementById('terms');

const setError = (input, message) => {
  input.setAttribute('aria-invalid', String(Boolean(message)));
  document.getElementById(`${input.id}-error`).textContent = message;
  if (message) delete input.dataset.valid;
};
const validate = () => {
  setError(nameInput, nameInput.value.trim() ? '' : 'Please enter your full name.');
  const address = email.value.trim();
  setError(email, !address ? 'Please enter your email address.' : email.validity.typeMismatch ? 'Please enter a valid email address.' : '');
  setError(password, !password.value ? 'Please create a password.' : password.value.length < 12 ? 'Use at least 12 characters.' : '');
  setError(confirmation, !confirmation.value ? 'Please confirm your password.' : confirmation.value !== password.value ? 'The passwords do not match.' : '');
  setError(terms, terms.checked ? '' : 'Please agree to the terms before continuing.');
  const firstInvalid = form.querySelector('[aria-invalid="true"]');
  firstInvalid?.focus();
  return !firstInvalid;
};
[nameInput, email, password, confirmation].forEach(input => input.addEventListener('input', () => {
  if (input.getAttribute('aria-invalid') === 'true') setError(input, '');
  input.dataset.valid = String(Boolean(input.value.trim()) && input.validity.valid && (input !== password || input.value.length >= 12) && (input !== confirmation || input.value === password.value));
  if (input === password && confirmation.value) confirmation.dataset.valid = String(confirmation.value === password.value);
}));
terms.addEventListener('change', () => setError(terms, ''));
form.addEventListener('submit', event => { if (!validate()) event.preventDefault(); });
document.querySelectorAll('.password-toggle').forEach(button => button.addEventListener('click', () => {
  const input = document.getElementById(button.getAttribute('aria-controls'));
  const showing = input.type === 'password';
  input.type = showing ? 'text' : 'password';
  button.setAttribute('aria-pressed', String(showing));
  button.setAttribute('aria-label', `${showing ? 'Hide' : 'Show'} ${input === confirmation ? 'confirmation password' : 'password'}`);
  input.focus();
}));
document.querySelectorAll('[data-legal-dialog]').forEach(link => link.addEventListener('click', event => {
  const dialog = document.getElementById(link.dataset.legalDialog);
  if (typeof dialog?.showModal !== 'function' || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  dialog.showModal();
}));
