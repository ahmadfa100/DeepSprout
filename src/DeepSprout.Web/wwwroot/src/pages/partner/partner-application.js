// Dedicated Partner application. All rules (email confirmation, validation, evidence screening,
// duplicate checks, Admin review) are enforced by /api/institutions; this script only guides the person.
const form = document.getElementById('partner-form');
const views = Object.fromEntries([...document.querySelectorAll('[data-view]')].map(node => [node.dataset.view, node]));
const errorBox = document.querySelector('[data-error]');
const token = form.querySelector('input[name=__RequestVerificationToken]').value;
const steps = document.querySelectorAll('[data-partner-steps] .partner-step');
const fileTitle = form.querySelector('[data-file-name]');
const uploadPrompt = fileTitle.textContent;
const documentInput = form.elements.document;
const documentStatus = form.querySelector('#partner-document-status');
const reviewButton = form.querySelector('[data-next="5"]');
const retryDocument = form.querySelector('[data-retry-document]');
const drop = form.querySelector('[data-drop]');
const coverInput = form.elements.cover;
const coverDrop = form.querySelector('[data-cover-drop]');
const coverPreview = form.querySelector('[data-cover-preview]');
const coverStatus = form.querySelector('[data-cover-status]');
const COVER_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

const LABELS = {
  entityName: 'Institution', institutionType: 'Type', sector: 'Sector', city: 'Governorate',
  officialEmail: 'Official email', phone: 'Official phone', registrationNumber: 'Registration reference',
  issuingAuthority: 'Issuing authority', representative: 'Representative', position: 'Position',
  description: 'Institution description', website: 'Official website', response: 'Response to reviewer'
};
const STATUS = {
  Submitted: ['Pending verification', 'is-pending', 'A DeepSprout Admin is reviewing your application. You will see the decision here.'],
  MoreInfo: ['More information needed', 'is-info', 'The reviewer asked for more information. Update your application below.'],
  Approved: ['Approved', 'is-success', 'Your Institution is verified and your Representative workspace is ready.'],
  Rejected: ['Not approved', 'is-error', 'This application was not approved. You can submit a new application with updated details.'],
  Suspended: ['Suspended', 'is-error', 'This Institution is suspended. Contact DeepSprout support for help.']
};

let requirements, current = null, requestId = crypto.randomUUID();
let acceptedDocument, validationVersion = 0, validationQueue = Promise.resolve(), expiryTimer;
// The cover is optional: a newly chosen file, the saved one (when updating), or removed.
let coverFile = null, savedCover = null, removeSavedCover = false, coverUrl = '';

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => value ? new Date(value).toLocaleDateString(undefined, {day:'numeric', month:'long', year:'numeric'}) : '';

function show(view) {
  for (const [name, node] of Object.entries(views)) node.hidden = name !== view;
}
function fail(message) {
  errorBox.textContent = message;
  errorBox.hidden = !message;
  if (message) errorBox.scrollIntoView({block:'nearest', behavior:'smooth'});
}
function markStep(number) {
  steps.forEach(step => {
    const n = Number(step.dataset.step);
    step.className = 'partner-step ' + (n < number ? 'is-done' : n === number ? 'is-current' : 'is-upcoming');
    step.querySelector('.partner-step-dot').textContent = n < number ? '✓' : String(n);
    if (n === number) step.setAttribute('aria-current', 'step'); else step.removeAttribute('aria-current');
  });
}

async function api(path, options = {}) {
  const response = await fetch('/api/institutions/' + path, {
    cache: 'no-store', ...options,
    headers: {Accept: 'application/json', ...(options.method && options.method !== 'GET' ? {RequestVerificationToken: token} : {}),
      ...options.headers}
  });
  if (response.status === 401) { location.href = '/src/pages/auth/login/login.html?returnUrl=%2Fpartner%2Fapplication'; throw new Error('Sign in again.'); }
  if (!response.ok) {
    const type = response.headers.get('content-type') || '';
    const text = type.includes('text/plain') || type.includes('application/json') ? await response.text() : '';
    const error = new Error(response.status === 413 ? 'The selected document exceeds the 5 MB limit.'
      : (response.status < 500 || response.status === 503) && text && !text.startsWith('{') ? text
      : path === 'application-document' ? 'We could not validate the document. Please try again or choose another file.'
      : 'The application could not be saved. Try again.');
    error.status = response.status;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

function fillSelects() {
  const options = (select, pairs) => select.insertAdjacentHTML('beforeend',
    pairs.map(([value, label]) => `<option value="${esc(value)}">${esc(label)}</option>`).join(''));
  options(form.elements.institutionType, Object.keys(requirements.types).map(t => [t, t]));
  options(form.elements.sector, requirements.sectors.map(s => [s, s]));
  // Jordan's 12 governorates; the Arabic name is shown quietly and is searchable too.
  form.elements.city.insertAdjacentHTML('beforeend', requirements.governorates.map(({name, arabicName}) =>
    `<option value="${esc(name)}" data-sub="${esc(arabicName)}" data-search="${esc(arabicName)}">${esc(name)}</option>`).join(''));
}

function updateEvidenceGuide() {
  const type = form.elements.institutionType.value;
  document.querySelector('[data-evidence-type]').textContent = type && type !== 'Other'
    ? `For a ${type.toLowerCase()}` : 'Accepted documents';
  document.querySelector('[data-evidence-policy]').textContent =
    requirements.types[type] || 'Choose an Institution type to see which document to provide.';
}

function fields() {
  const data = new FormData(form);
  const result = {};
  for (const key of Object.keys(LABELS)) {
    const value = String(data.get(key) || '').trim();
    if (value) result[key] = value;
  }
  return result;
}

function fieldError(input, message) {
  const label = input.closest('label');
  label.classList.toggle('has-error', Boolean(message));
  let note = label.querySelector('.partner-field-error');
  if (!note) {
    note = document.createElement('small');
    note.className = 'partner-field-error';
    note.id = `partner-error-${input.name}`;
    label.append(note);
  }
  note.textContent = message || '';
  input.setAttribute('aria-invalid', String(Boolean(message)));
  const descriptions = (input.getAttribute('aria-describedby') || '').split(/\s+/).filter(id => id && id !== note.id);
  if (message) descriptions.push(note.id);
  if (descriptions.length) input.setAttribute('aria-describedby', descriptions.join(' '));
  else input.removeAttribute('aria-describedby');
}

function validate(panel) {
  let first = null;
  for (const input of panel.querySelectorAll('input:not([type=file]):not([type=checkbox]), select, textarea')) {
    const message = input.required && !input.value.trim() ? 'This field is required.'
      : input.type === 'email' && input.value && !input.checkValidity() ? 'Enter a valid email address.'
      : input.type === 'url' && input.value && (!input.checkValidity() || !/^https?:\/\//i.test(input.value))
        ? 'Enter the full website address beginning with https:// or http://.' : '';
    fieldError(input, message);
    if (message && !first) first = input;
  }
  if (panel.dataset.panel === '4') {
    if (!acceptedDocument) { fail('Validate your document before continuing.'); return false; }
    if (!form.elements.declaration.checked) { fail('Confirm the declaration to continue.'); return false; }
  }
  if (first) { first.focus(); fail('Complete the highlighted fields.'); return false; }
  fail('');
  return true;
}

function renderReview() {
  const values = fields();
  const preview = coverFile ? coverUrl : !removeSavedCover && savedCover ? savedCover.url : '';
  const cover = preview ? `${esc(coverFile ? coverFile.name : 'Current cover image')}<img class="partner-review-cover" src="${esc(preview)}" alt="">` : 'None';
  document.querySelector('[data-review]').innerHTML = `<dl>${Object.entries(values).map(([key, value]) =>
    `<div><dt>${esc(LABELS[key])}</dt><dd>${esc(value)}</dd></div>`).join('')}
    <div><dt>Country</dt><dd>Jordan</dd></div>
    <div><dt>Official document</dt><dd>${esc(acceptedDocument.name)}</dd></div>
    <div><dt>Cover image</dt><dd>${cover}</dd></div></dl>`;
}

/* ------------------------------------------------------------ cover */

function showCover(src, name) {
  coverPreview.hidden = !src;
  if (src) coverPreview.src = src; else coverPreview.removeAttribute('src');
  form.querySelector('[data-cover-empty]').hidden = Boolean(src);
  form.querySelector('[data-cover-actions]').hidden = !src;
  form.querySelector('[data-cover-name]').textContent = name || '';
  coverDrop.classList.toggle('has-file', Boolean(src));
}
function coverMessage(message, error = false) {
  coverStatus.textContent = message;
  coverStatus.hidden = !message;
  coverStatus.classList.toggle('is-error', error);
  coverDrop.classList.toggle('has-error', error);
  coverInput.setAttribute('aria-invalid', String(error));
}
function resetCover(saved) {
  if (coverUrl) URL.revokeObjectURL(coverUrl);
  coverFile = null; coverUrl = ''; removeSavedCover = false; savedCover = saved || null;
  coverInput.value = '';
  coverMessage('');
  showCover(savedCover?.url || '', savedCover ? 'Current cover image' : '');
}
coverInput.addEventListener('change', () => {
  const file = coverInput.files[0];
  if (!file) return;
  if (!COVER_TYPES.includes(file.type)) { coverInput.value = ''; coverMessage('Choose a JPG, PNG or WebP image.', true); return; }
  if (file.size > requirements.coverMaxBytes) { coverInput.value = ''; coverMessage('The cover image exceeds the 5 MB limit.', true); return; }
  if (coverUrl) URL.revokeObjectURL(coverUrl);
  coverFile = file;
  coverUrl = URL.createObjectURL(file);
  coverMessage('');
  showCover(coverUrl, file.name);
});
form.querySelector('[data-cover-remove]').addEventListener('click', () => {
  if (coverUrl) URL.revokeObjectURL(coverUrl);
  coverFile = null; coverUrl = ''; coverInput.value = '';
  if (savedCover) removeSavedCover = true;
  coverMessage('');
  showCover('', '');
  coverInput.focus();
});

// Runs after the application is saved: a cover problem never undoes the submitted application.
async function saveCover(applicationId) {
  if (coverFile) {
    const body = new FormData();
    body.set('cover', coverFile);
    await api(`applications/${applicationId}/cover`, {method: 'PUT', body});
  } else if (removeSavedCover) {
    await api(`applications/${applicationId}/cover`, {method: 'DELETE'});
  }
}

function goTo(step) {
  form.querySelectorAll('[data-panel]').forEach(panel => { panel.hidden = panel.dataset.panel !== String(step); });
  if (step === 5) renderReview();
  if (step === 4 && !acceptedDocument && !documentInput.files.length && current?.document?.status === 'Available')
    validateDocument();
  markStep(step);
  const heading = form.querySelector(`[data-panel="${step}"] legend`);
  heading.tabIndex = -1;
  heading.focus({preventScroll:true});
  heading.scrollIntoView({block:'start', behavior:matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth'});
}

function openForm(detail) {
  current = detail;
  form.reset();
  validationVersion++;
  clearTimeout(expiryTimer);
  setDocumentState('');
  fileTitle.textContent = uploadPrompt;
  drop.classList.remove('has-file');
  if (detail?.claim?.fields) for (const [key, value] of Object.entries(detail.claim.fields))
    if (form.elements[key] && form.elements[key].type !== 'file') form.elements[key].value = value;
  resetCover(detail?.cover);
  document.querySelector('[data-keep-document]').hidden = detail?.document?.status !== 'Available';
  document.querySelector('[data-response]').hidden = !detail;
  updateEvidenceGuide();
  show('form');
  goTo(3);
}

function statusView(summary, institutions) {
  const [label, tone, message] = STATUS[summary.status] || [summary.status, 'is-pending', ''];
  const workspace = summary.status === 'Approved' && institutions[0]
    ? `<a class="partner-primary" href="/workspaces.html?partner=live#/organization/dashboard?institution=${esc(institutions[0].id)}">Open Representative workspace</a>` : '';
  const action = summary.status === 'MoreInfo' ? '<button type="button" class="partner-primary" data-update>Update application</button>'
    : summary.status === 'Rejected' ? '<button type="button" class="partner-secondary" data-new>Start a new application</button>' : '';
  views.status.innerHTML = `<div class="partner-status">
    <span class="partner-badge ${tone}">${esc(label)}</span>
    <h2>${esc(summary.name)}</h2>
    <p class="partner-hint">${esc(message)}</p>
    ${summary.decisionReason ? `<blockquote class="partner-reason"><strong>Reviewer note</strong>${esc(summary.decisionReason)}</blockquote>` : ''}
    <ol class="partner-timeline">
      <li class="is-done"><strong>Submitted</strong><span>${esc(date(summary.submittedAtUtc))}</span></li>
      <li class="${summary.decidedAtUtc ? 'is-done' : 'is-current'}"><strong>Admin review</strong><span>${summary.decidedAtUtc ? esc(date(summary.decidedAtUtc)) : 'In progress'}</span></li>
      <li class="${summary.status === 'Approved' ? 'is-done' : ''}"><strong>Representative workspace</strong><span>${summary.status === 'Approved' ? 'Ready' : 'After approval'}</span></li>
    </ol>
    <div class="partner-actions">${workspace}${action}</div>
  </div>`;
  views.status.querySelector('[data-update]')?.addEventListener('click', async () => {
    try { openForm(await api('applications/' + summary.id)); } catch (error) { fail(error.message); }
  });
  views.status.querySelector('[data-new]')?.addEventListener('click', () => { requestId = crypto.randomUUID(); openForm(null); });
  show('status');
  markStep(6);
}

async function load() {
  try {
    const [needs, applications, institutions] = await Promise.all([
      api('application-requirements'), api('applications'), api('mine')]);
    requirements = needs;
    fillSelects();
    const latest = applications[0];
    if (latest) statusView(latest, institutions);
    else openForm(null);
  } catch (error) {
    show('');
    fail(error.message);
  }
}

form.addEventListener('click', event => {
  const target = event.target.closest('[data-next]');
  if (!target) return;
  const next = Number(target.dataset.next);
  const panel = target.closest('[data-panel]');
  if (next > Number(panel.dataset.panel) && !validate(panel)) return;
  fail('');
  goTo(next);
});
form.elements.institutionType.addEventListener('change', updateEvidenceGuide);
function setDocumentState(message, {accepted, retry = false, invalid = false} = {}) {
  acceptedDocument = accepted;
  reviewButton.disabled = !accepted;
  retryDocument.hidden = !retry;
  drop.classList.toggle('has-error', invalid);
  documentInput.setAttribute('aria-invalid', String(invalid));
  documentStatus.textContent = message;
  documentStatus.hidden = !message;
}

function validateDocument() {
  const file = documentInput.files[0];
  const version = ++validationVersion;
  clearTimeout(expiryTimer);
  fileTitle.textContent = file ? `${file.name} · ${file.size < 1048576 ? Math.max(1, Math.round(file.size / 1024)) + ' KB' : (file.size / 1048576).toFixed(1) + ' MB'}` : uploadPrompt;
  drop.classList.toggle('has-file', Boolean(file));
  fail('');
  if (!file && current?.document?.status !== 'Available') { setDocumentState(''); return; }
  if (file?.size > requirements.maxBytes) {
    setDocumentState('The selected document exceeds the 5 MB limit.', {invalid: true});
    return;
  }
  setDocumentState('Validating your document…');
  const body = new FormData();
  body.set('requestId', requestId);
  if (current) body.set('applicationId', current.summary.id);
  if (file) body.set('document', file);
  validationQueue = validationQueue.then(async () => {
    if (version !== validationVersion) return;
    try {
      const result = await api('application-document', {method: 'POST', body});
      if (version !== validationVersion) return;
      const accepted = {...result, name: file?.name || current.document.name};
      setDocumentState(result.status === 'Quarantined'
        ? 'Document received. You can continue to review.'
        : 'Document validated.', {accepted});
      expiryTimer = setTimeout(() => {
        if (version !== validationVersion) return;
        if (!form.querySelector('[data-panel="5"]').hidden && form.querySelector('[data-submit]').disabled) return;
        documentExpired();
      }, Math.max(0, Date.parse(result.expiresAt) - Date.now()));
    } catch (error) {
      if (version === validationVersion) setDocumentState(error.message, {retry: true, invalid: true});
    }
  });
}

function documentExpired(message = 'Document validation expired. Validate the document again before submitting.') {
  if (!form.querySelector('[data-panel="5"]').hidden) goTo(4);
  setDocumentState(message, {retry: true, invalid: true});
}

documentInput.addEventListener('change', validateDocument);
retryDocument.addEventListener('click', validateDocument);

form.addEventListener('submit', async event => {
  event.preventDefault();
  const button = form.querySelector('[data-submit]');
  if (button.disabled || !acceptedDocument || button.closest('fieldset').hidden) return;
  button.disabled = true;
  button.textContent = 'Submitting…';
  fail('');
  try {
    const updating = current?.summary?.status === 'MoreInfo';
    const body = JSON.stringify({requestId, fields: fields(), declaration: form.elements.declaration.checked,
      expectedVersion: updating ? current.summary.version : null, documentToken: acceptedDocument.documentToken});
    const saved = await api('applications' + (updating ? '/' + current.summary.id : ''), {
      method: updating ? 'PUT' : 'POST', body, headers: {'Content-Type': 'application/json'}});
    clearTimeout(expiryTimer);
    let coverError = '';
    try { await saveCover(saved.id); } catch (error) { coverError = error.message; }
    const [applications, institutions] = await Promise.all([api('applications'), api('mine')]);
    statusView(applications[0], institutions);
    if (coverError) fail(`Your application was submitted, but the cover image was not saved: ${coverError} You can add it when you update the application.`);
    window.scrollTo({top: 0, behavior: 'smooth'});
  } catch (error) {
    if (error.status === 422) documentExpired(error.message);
    else fail(error.message);
  } finally {
    button.disabled = false;
    button.textContent = 'Submit application';
  }
});

load();
