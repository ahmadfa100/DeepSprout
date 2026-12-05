import * as u from './ui.js';

const roles = [['Coach','Coaches'],['Supervisor','Supervisors'],['Representative','Myself']];
const key = value => String(value || '').toLowerCase();

export function sessionTeam({options = [], host, supervisors = [], suffix = '', currentName = '', outdoor = false} = {}) {
  const name = 'host'+suffix;
  const selected = options.find(person => key(person.key) === key(host));
  const active = selected?.role || 'Representative';
  const supervisorsAvailable = options.filter(person=>person.role === 'Supervisor');
  const tabs = outdoor ? roles.slice(1) : roles;
  return `<fieldset class="builder-section" data-session-team>
    <legend>Session team</legend>
    <strong>Session Host</strong>
    <p class="iw-muted" data-host-current>${u.esc(selected ? 'Selected: '+selected.name :
      currentName ? 'Current host: '+currentName : host ? 'The previous host is unavailable. Choose another person.' : 'Choose who will lead the session.')}</p>
    <div class="actions" role="tablist" aria-label="Session Host">
      ${tabs.map(([role,label])=>`<button type="button" class="button ${role === active ? 'secondary' : 'quiet'} small"
        role="tab" id="${name}-${role}" aria-selected="${role === active}" aria-controls="${name}-panel-${role}"
        tabindex="${role === active ? 0 : -1}" data-host-tab="${role}">${label}</button>`).join('')}
    </div>
    ${tabs.map(([role,label])=>{
      const people = options.filter(person=>person.role === role);
      return `<div id="${name}-panel-${role}" role="tabpanel" aria-labelledby="${name}-${role}"
        data-host-panel="${role}" ${role === active ? '' : 'hidden'}>
        ${people.length >= 8 ? `<label class="field">Search ${label.toLowerCase()}<input type="search" data-host-search></label>` : ''}
        <ul class="iw-mini-list">${people.map(person=>`<li data-host-person="${u.esc(person.name)}"><label class="person-line">
          <input type="radio" name="${name}" value="${u.esc(person.key)}" data-host-name="${u.esc(person.name)}"
            ${key(person.key) === key(host) ? 'checked' : ''}>
          ${u.avatar(person.name)}<span><strong>${u.esc(person.name)}</strong><small>${u.esc(person.role)}${person.scope ? ' · '+u.esc(person.scope) : ''}</small></span>
          </label></li>`).join('')}</ul>
        ${people.length ? '<p class="iw-muted" data-host-empty hidden>No matching staff.</p>' : '<p class="iw-muted">No eligible staff in this tab.</p>'}
      </div>`;
    }).join('')}
    <div data-attendance-team>
      <strong>Attendance Supervisors</strong>
      <p class="iw-muted" data-supervisor-warning>Assign an active Supervisor before recording attendance.</p>
      ${supervisorsAvailable.map(person=>u.checkbox('attendanceSupervisor'+suffix,person.name,
        supervisors.some(id=>key(id) === key(person.key)),person.key)).join('')}
    </div>
    <input type="hidden" name="teamPresent${suffix}" value="1">
  </fieldset>`;
}

export function mountSessionTeam(root) {
  if (!root || root.dataset.mounted) return;
  root.dataset.mounted = 'true';
  const tabs = [...root.querySelectorAll('[data-host-tab]')];
  const select = tab => {
    tabs.forEach(button=>{
      const active = button === tab;
      button.setAttribute('aria-selected',String(active));
      button.tabIndex = active ? 0 : -1;
      button.classList.toggle('secondary',active);
      button.classList.toggle('quiet',!active);
    });
    root.querySelectorAll('[data-host-panel]').forEach(panel=>panel.hidden = panel.dataset.hostPanel !== tab.dataset.hostTab);
  };
  tabs.forEach((tab,index)=>{
    tab.addEventListener('click',()=>select(tab));
    tab.addEventListener('keydown', event=>{
      const next = {ArrowRight:(index+1)%tabs.length, ArrowLeft:(index+tabs.length-1)%tabs.length,
        Home:0,End:tabs.length-1}[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(tabs[next]);
      tabs[next].focus();
    });
  });
  root.querySelectorAll('[data-host-search]').forEach(input=>input.addEventListener('input',()=>{
    const panel = input.closest('[data-host-panel]');
    const term = input.value.toLowerCase().trim();
    const people = [...panel.querySelectorAll('[data-host-person]')];
    people.forEach(row=>row.hidden = !row.dataset.hostPerson.toLowerCase().includes(term));
    panel.querySelector('[data-host-empty]').hidden = people.some(row=>!row.hidden);
  }));
  const suffix = root.querySelector('[name^=teamPresent]').name.slice('teamPresent'.length);
  const attendance = root.closest('form').elements[suffix ? 'attendance'+suffix : 'attendanceRequired'];
  const update = () => {
    root.querySelector('[data-attendance-team]').hidden = !attendance?.checked && attendance?.value !== '1';
    root.querySelector('[data-supervisor-warning]').hidden = !!root.querySelector('input[type=checkbox]:checked');
  };
  attendance?.addEventListener('change',update);
  root.addEventListener('change',event=>{
    if (event.target.dataset.hostName)
      root.querySelector('[data-host-current]').textContent = 'Selected: '+event.target.dataset.hostName;
    update();
  });
  update();
}
