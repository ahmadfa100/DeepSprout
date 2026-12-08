import * as u from './ui.js';

const e = u.esc;
export const documentTitle = 'Institution verification document';
const sections = [
  ['Institution', [
    ['entityName', 'Official Institution name', 'text', 120],
    ['institutionType', 'Institution type'],
    ['sector', 'Sector'],
    ['registrationNumber', 'Registration or licence reference (if applicable)', 'text', 200, true],
    ['issuingAuthority', 'Issuing authority (if applicable)', 'text', 200, true]
  ]],
  ['Location and contact', [
    ['city', 'Governorate'],
    ['officialEmail', 'Official email', 'email', 254],
    ['phone', 'Official telephone', 'tel', 40]
  ]],
  ['Representative', [
    ['representative', 'Applicant’s full name', 'text', 200],
    ['position', 'Position at the Institution', 'text', 200]
  ]]
];

function field([key, label, type, length, optional], details, requirements) {
  const value = details[key] || '';
  if (key === 'institutionType' || key === 'sector') {
    const choices = key === 'institutionType' ? Object.keys(requirements.types) : requirements.sectors;
    return u.select(key, label, [['', 'Choose…'], ...choices.map(choice => [choice, choice])], value, true);
  }
  // Jordan-first: the Institution's governorate; the server assigns the country (JO).
  if (key === 'city') {
    const html = u.select(key, label, [['', 'Choose a governorate'], ...requirements.governorates.map(g => [g.name, g.name])], value, true);
    return requirements.governorates.reduce((out, g) => out.replace(`<option value="${e(g.name)}" `,
      `<option value="${e(g.name)}" data-sub="${e(g.arabicName)}" data-search="${e(g.arabicName)}" `), html);
  }
  return u.field(key, label, value, type, !optional, 'maxlength="' + length + '"');
}

export function formMarkup(detail, requirements, applicantName) {
  const details = detail?.claim?.fields || {representative:applicantName};
  const available = detail?.document?.status === 'Available';
  return sections.map(([title, fields]) => `<section class="phase8-section"><h2>${e(title)}</h2>
    <div class="form-grid">${fields.map(item => field(item, details, requirements)).join('')}</div></section>`).join('')
    + `<section class="phase8-section"><h2>${documentTitle}</h2><p data-evidence-policy>
      ${e(requirements.types[details.institutionType] || 'Select an Institution type to see which document to provide.')}</p>
      <div class="phase8-upload">${u.field('document', available ? 'Replace supporting document (optional)' : 'Upload supporting document', '', 'file', !available,
        'accept=".pdf,.docx" aria-describedby="phase8-upload-limits"')}
      <small id="phase8-upload-limits">One PDF or Word (.docx) file, up to 5 MB. Leave out passports and national IDs.</small>
      ${available ? '<small>Leave this field empty to keep the current document.</small>' : ''}
      </div>${detail ? `<label class="field"><span>Response to the review request (optional)</span><textarea name="response" maxlength="2000" rows="3">${e(details.response || '')}</textarea></label>` : ''}</section>`;
}

export function readFields(form) {
  const data = new FormData(form);
  const entries = sections.flatMap(([, fields]) => fields).map(([key]) => [key, String(data.get(key) || '').trim()]);
  if (data.has('response')) entries.push(['response', String(data.get('response')).trim()]);
  return Object.fromEntries(entries);
}

export function reviewMarkup(details) {
  const groups = sections.map(([title, fields]) => `<section class="phase8-section"><h3>${e(title)}</h3>
    <dl class="preview-facts">${fields.filter(([key]) => details[key]).map(([key, label]) =>
      `<div><dt>${e(label.replace(' (if applicable)', ''))}</dt><dd>${e(details[key])}</dd></div>`).join('')}</dl></section>`);
  return groups.join('') + (details.response ? `<h3>Response to reviewer</h3><p>${e(details.response)}</p>` : '');
}

export function documentMarkup(document) {
  if (!document) return '<p>No verification document is attached.</p>';
  const size = document.bytes < 1048576
    ? `${Math.max(1, Math.round(document.bytes / 1024))} KB`
    : `${(document.bytes / 1048576).toFixed(1)} MB`;
  const status = {Available:'Available',Quarantined:'Preparing for review'}[document.status] || 'Unavailable';
  const attachment = `<dl class="preview-facts">
    <div><dt>Document name</dt><dd>${e(document.name)}</dd></div>
    <div><dt>File size</dt><dd>${e(size)}</dd></div>
    <div><dt>Uploaded</dt><dd>${e(u.date(document.createdAtUtc))}</dd></div>
    <div><dt>Status</dt><dd>${e(status)}</dd></div></dl>`;
  if (document.status !== 'Available') return attachment;
  const preview = document.previewUrl
    ? `<a class="button quiet" href="${e(document.previewUrl)}" target="_blank" rel="noopener noreferrer" aria-label="View Document (opens in a new tab)">View Document</a>` : '';
  const download = document.downloadUrl
    ? `<a class="button quiet" href="${e(document.downloadUrl)}" download>Download Document</a>` : '';
  return download ? attachment + `<div class="actions">${preview}${download}</div>` : attachment;
}
