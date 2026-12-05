import {esc} from '../ui.js';

export const methods = {Written:'Written Response',File:'File Upload',Image:'Image Upload',Link:'External Link',Physical:'Physical Submission'};
const open = (url,label) => {
  try {
    const link = new URL(url);
    if (link.protocol === 'https:' && !link.username && !link.password)
      return `<a href="${esc(link.href)}" target="_blank" rel="noopener noreferrer">${esc(label)}</a>`;
  } catch { /* Historical records can have unavailable links. */ }
  return '';
};

export function instructions(options) {
  if (!options) return '';
  return (options.resourceUrl ? `<p>${open(options.resourceUrl,'Open assignment resource')}</p>` : '')+
    (options.methods.includes('Physical') ? `<p><strong>Physical delivery</strong><br>${esc(options.deliveryInstructions)}<br>
      ${esc(options.deliveryLocation)} · ${esc(options.deliveryRecipient)}
      ${options.deliveryDeadline ? '<br>Deliver by '+esc(new Date(options.deliveryDeadline).toLocaleString()) : ''}</p>` : '');
}

export function attemptDetails(item) {
  const files = item.files || [];
  return `<p><strong>${esc(methods[item.method] || 'Submission')}</strong></p>
    ${item.method === 'Link' ? `<p>${open(item.body,'Open submitted work')}</p>` : item.body ? `<p class="tk-instructions">${esc(item.body)}</p>` : ''}
    ${files.length ? '<ul>'+files.map(file=>`<li><a href="${esc(file.url)}" download>${esc(file.name)}</a>
      ${/\.(png|jpe?g|txt)$/i.test(file.name) ? `<a href="${esc(file.url)}?preview=true" target="_blank" rel="noopener">Preview</a>` : ''}</li>`).join('')+'</ul>' : ''}
    ${item.method === 'Physical' ? `<p>${item.receivedAtUtc ?
      'Received by '+esc(item.receivedBy)+' on '+esc(new Date(item.receivedAtUtc).toLocaleString()) :
      'Awaiting receipt confirmation'}${item.receiptNotes ? '<br>'+esc(item.receiptNotes) : ''}</p>` : ''}`;
}

export function fields(options, limits) {
  const allowed = options?.methods || ['Written'];
  const shown = format => allowed[0] === format ? '' : 'hidden';
  return `${allowed.length > 1 ? `<label class="tk-field"><span>Submission method</span><select name="method">
    ${allowed.map(method=>`<option value="${method}">${methods[method]}</option>`).join('')}</select></label>` :
    `<input type="hidden" name="method" value="${allowed[0]}">`}
    ${allowed.includes('Written') ? `<label class="tk-field" data-work-method="Written" ${shown('Written')}><span>Written response</span>
      <textarea name="text" rows="4" maxlength="12000" ${allowed[0] === 'Written' ? 'required' : 'disabled'}></textarea></label>` : ''}
    ${allowed.includes('Link') ? `<label class="tk-field" data-work-method="Link" ${shown('Link')}><span>HTTPS link to your work</span>
      <input name="link" type="url" maxlength="2000" ${allowed[0] === 'Link' ? 'required' : 'disabled'}></label>` : ''}
    ${allowed.filter(method=>method === 'File' || method === 'Image').map(method=>`
      <label class="tk-field" data-work-method="${method}" ${shown(method)}><span>${methods[method]}</span>
        <input name="upload-${method}" type="file" accept="${method === 'Image' ? '.png,.jpg,.jpeg' : '.pdf,.docx,.txt,.png,.jpg,.jpeg'}"
          multiple ${allowed[0] === method ? 'required' : 'disabled'}>
        <small>Up to ${limits?.maxCount ?? 3} files, ${(limits?.maxBytes ?? 5242880)/1048576} MB each.</small></label>`).join('')}
    ${allowed.includes('Physical') ? `<label class="tk-field" data-work-method="Physical" ${shown('Physical')}>
      <span>Handover note (optional)</span><textarea name="physicalNote" rows="3" maxlength="12000"></textarea>
      <small>Your Coach confirms receipt after handover.</small></label>` : ''}`;
}

export function changeMethod(field) {
  if (field.name !== 'method' || !field.form?.matches('[data-tk-submit]')) return;
  field.form.querySelectorAll('[data-work-method]').forEach(panel=>{
    const active = panel.dataset.workMethod === field.value;
    panel.hidden = !active;
    const input = panel.querySelector('input,textarea');
    input.disabled = !active;
    input.required = active && field.value !== 'Physical';
  });
}
