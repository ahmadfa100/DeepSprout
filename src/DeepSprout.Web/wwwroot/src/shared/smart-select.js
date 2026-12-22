/**
 * Smart dropdown: one consistent list for every plain single <select> on the platform.
 *
 * The native select stays the source of truth: forms and FormData read it, existing `change`
 * handlers receive its events, and test tools can still drive it. This layer only draws a
 * styled trigger over it and a results list that follows one rule set:
 *
 *   1–4 options   all rows shown
 *   5–9 options   up to four full rows at a time, scrolls vertically
 *   10+ options   a search box, then up to four full rows at a time, scrolls vertically
 *
 * Filter chips appear only when the options carry real attributes (`data-tags="Free|Online"`,
 * at least two distinct tags). An option can add `data-sub` (a quiet second label) and
 * `data-search` (extra words to match). Opt out with `data-native` on the select.
 *
 * Loaded as a classic script or imported as a module; either way it enhances the page itself.
 */
(() => {
  if (typeof document === 'undefined' || window.DeepSproutSmartSelect) return;

  const VISIBLE_ROWS = 4;
  const SEARCH_FROM = 10;
  const selector = 'select:not([multiple]):not([data-native]):not(.iw-picker-native):not(.ss-native)';
  const nativeValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
  const nativeIndex = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'selectedIndex');
  const supportsPopover = typeof HTMLElement.prototype.showPopover === 'function';
  const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const fold = text => String(text || '').normalize('NFD').replace(/[̀-ًͯ-ٟ]/g, '').toLocaleLowerCase();
  const instances = new WeakMap();
  let uid = 0, active = null;

  // The stylesheet sits next to this file.
  const cssUrl = (document.currentScript?.src || `${location.origin}/src/shared/smart-select.js`).replace(/\.js(\?.*)?$/, '.css');
  if (!document.querySelector('link[data-smart-select]')) {
    const link = document.createElement('link');
    link.rel = 'stylesheet'; link.href = cssUrl; link.dataset.smartSelect = '';
    document.head.append(link);
  }

  // Visual properties copied from the select, so each page keeps its own field look.
  const COPY = ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'color', 'backgroundColor',
    'borderTopWidth', 'borderRightWidth', 'borderBottomWidth', 'borderLeftWidth', 'borderTopStyle', 'borderRightStyle',
    'borderBottomStyle', 'borderLeftStyle', 'borderTopColor', 'borderRightColor', 'borderBottomColor', 'borderLeftColor',
    'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius',
    'paddingTop', 'paddingBottom', 'paddingLeft', 'paddingRight', 'boxShadow', 'textAlign'];

  function labelText(select) {
    if (select.getAttribute('aria-label')) return select.getAttribute('aria-label');
    const by = select.getAttribute('aria-labelledby');
    if (by) return by.split(/\s+/).map(id => document.getElementById(id)?.textContent || '').join(' ').trim();
    const label = select.labels?.[0];
    if (!label) return select.name || 'Choose an option';
    const copy = label.cloneNode(true);
    copy.querySelectorAll('select, .ss-trigger, .ss-value, small, em, [hidden], .partner-field-error, .field-error').forEach(node => node.remove());
    return copy.textContent.replace(/\s+/g, ' ').trim() || select.name || 'Choose an option';
  }

  // A leading empty option of a required select is a prompt, not a choice.
  const isPlaceholder = (select, option) => option.index === 0 && option.value === '' &&
    (select.required || option.disabled || option.hidden || option.hasAttribute('data-placeholder'));

  class SmartSelect {
    constructor(select) {
      this.select = select;
      this.id = `ss-${++uid}`;
      this.query = '';
      this.tag = '';
      this.activeIndex = -1;
      const display = getComputedStyle(select).display;
      this.wrap = document.createElement('span');
      this.wrap.className = 'ss';
      this.wrap.style.display = display === 'inline' || display === 'inline-block' || display === 'inline-flex' ? 'inline-block' : 'block';
      select.before(this.wrap);
      this.wrap.append(select);
      select.classList.add('ss-native');
      select.tabIndex = -1;
      select.setAttribute('aria-hidden', 'true');

      this.trigger = document.createElement('button');
      this.trigger.type = 'button';
      this.trigger.className = 'ss-trigger';
      this.trigger.setAttribute('aria-haspopup', 'listbox');
      this.trigger.setAttribute('aria-expanded', 'false');
      this.trigger.innerHTML = '<span class="ss-value"></span><svg class="ss-caret" viewBox="0 0 24 24" aria-hidden="true"><path d="m7 10 5 5 5-5"/></svg>';
      this.valueLabel = this.trigger.querySelector('.ss-value');
      this.valueLabel.id = `${this.id}-value`;
      this.wrap.append(this.trigger);
      this.requiredHint = document.createElement('span');
      this.requiredHint.id = `${this.id}-required`;
      this.requiredHint.textContent = 'Required.';
      this.requiredHint.hidden = true;
      this.wrap.append(this.requiredHint);

      // Programmatic `select.value = …` keeps the trigger in step.
      const self = this;
      Object.defineProperty(select, 'value', { configurable: true,
        get() { return nativeValue.get.call(this); },
        set(v) { nativeValue.set.call(this, v); self.sync(); } });
      Object.defineProperty(select, 'selectedIndex', { configurable: true,
        get() { return nativeIndex.get.call(this); },
        set(v) { nativeIndex.set.call(this, v); self.sync(); } });

      select.addEventListener('change', () => this.sync());
      select.addEventListener('focus', () => this.trigger.focus());
      select.form?.addEventListener('reset', () => setTimeout(() => this.sync()));
      this.trigger.addEventListener('click', () => (this.pop ? this.close() : this.open()));
      this.trigger.addEventListener('keydown', event => this.onTriggerKey(event));
      new MutationObserver(() => { this.sync(); if (this.pop) this.render(); })
        .observe(select, { childList: true, subtree: true, attributes: true, characterData: true, attributeFilter: ['disabled', 'label', 'selected', 'hidden', 'required', 'aria-invalid', 'aria-describedby', 'data-tags', 'data-sub'] });
      this.sync();
      if (document.activeElement === select) this.trigger.focus({ preventScroll: true });
    }

    choices() {
      return [...this.select.options].filter(option => !isPlaceholder(this.select, option) && !option.hidden);
    }

    sync() {
      const { select, trigger } = this;
      const option = select.options[nativeIndex.get.call(select)];
      const placeholder = !option || (option.value === '' && isPlaceholder(select, option));
      this.wrap.hidden = select.hidden;
      this.valueLabel.textContent = option ? option.textContent.trim() : (select.options[0]?.textContent.trim() || 'Choose…');
      trigger.title = this.valueLabel.textContent;
      trigger.classList.toggle('is-placeholder', placeholder);
      trigger.disabled = select.disabled;
      trigger.setAttribute('aria-label', labelText(select));
      trigger.setAttribute('aria-invalid', select.getAttribute('aria-invalid') || 'false');
      const describedBy = [this.valueLabel.id, select.required ? this.requiredHint.id : null, select.getAttribute('aria-describedby')]
        .filter(Boolean).join(' ');
      trigger.setAttribute('aria-describedby', describedBy);
      this.copyLook();
    }

    copyLook() {
      const style = getComputedStyle(this.select);
      for (const key of COPY) this.trigger.style[key] = style[key];
      this.trigger.style.paddingInlineEnd = `calc(${style.paddingRight} + 18px)`;
      this.trigger.dir = style.direction;
    }

    /* ------------------------------------------------------------ list */

    open() {
      if (this.select.disabled || this.pop) return;
      active?.close();
      active = this;
      this.query = '';
      this.tag = '';
      this.copyLook();
      // Inside a modal dialog the rest of the page is inert, so the list must live in the dialog to be clickable.
      const host = this.select.closest('dialog[open]') || document.body;
      const pop = this.pop = document.createElement('div');
      pop.className = 'ss-pop';
      pop.dir = getComputedStyle(this.select).direction;
      if (supportsPopover) pop.popover = 'manual';
      const choices = this.choices();
      const tags = [...new Set(choices.flatMap(option => (option.dataset.tags || '').split('|').filter(Boolean)))];
      const searchable = choices.length >= SEARCH_FROM;
      const name = labelText(this.select);
      pop.innerHTML = `${searchable ? `<div class="ss-search"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="m16 16 4 4"/></svg><input type="search" autocomplete="off" spellcheck="false" placeholder="Search ${choices.length} options" aria-label="Search ${name}" aria-controls="${this.id}-list" aria-autocomplete="list"></div>` : ''}
        ${tags.length >= 2 ? `<div class="ss-filters" role="group" aria-label="Filter ${name}">${[['', 'All'], ...tags.map(tag => [tag, tag])].map(([tag, label]) => `<button type="button" data-tag="${tag.replace(/"/g, '&quot;')}" aria-pressed="${tag === ''}">${label.replace(/</g, '&lt;')}</button>`).join('')}</div>` : ''}
        <ul class="ss-list" id="${this.id}-list" role="listbox" tabindex="-1" aria-label="${name.replace(/"/g, '&quot;')}"></ul>
        <p class="ss-empty" role="status" hidden>${choices.length ? 'No matching options.' : 'No options available.'}</p>`;
      host.append(pop);
      this.list = pop.querySelector('.ss-list');
      this.search = pop.querySelector('.ss-search input');
      this.list.style.setProperty('--ss-rows', String(Math.min(VISIBLE_ROWS, Math.max(1, choices.length))));
      this.render();
      if (supportsPopover) pop.showPopover();
      this.place();
      if (!reduced()) pop.animate([{ opacity: 0, transform: `translateY(${pop.classList.contains('is-up') ? 6 : -6}px)` }, { opacity: 1, transform: 'none' }], { duration: 160, easing: 'cubic-bezier(.22,.61,.36,1)' });

      this.trigger.setAttribute('aria-expanded', 'true');
      this.trigger.setAttribute('aria-controls', `${this.id}-list`);
      this.wrap.classList.add('is-open');
      pop.addEventListener('keydown', event => this.onListKey(event));
      pop.addEventListener('click', event => {
        const chip = event.target.closest('.ss-filters button');
        if (chip) {
          this.tag = chip.dataset.tag;
          pop.querySelectorAll('.ss-filters button').forEach(button => button.setAttribute('aria-pressed', String(button === chip)));
          this.render();
          (this.search || this.list).focus();
          return;
        }
        const row = event.target.closest('[role=option]');
        if (row && row.getAttribute('aria-disabled') !== 'true') this.choose(Number(row.dataset.index));
      });
      pop.addEventListener('pointermove', event => {
        const row = event.target.closest('[role=option]');
        if (row) this.setActive(Number(row.dataset.index), false);
      });
      this.search?.addEventListener('input', () => { this.query = this.search.value; this.render(); });
      this.outside = event => { if (!this.wrap.contains(event.target) && !pop.contains(event.target)) this.close(); };
      this.reflow = () => (this.select.isConnected ? this.place() : this.close());
      document.addEventListener('pointerdown', this.outside, true);
      addEventListener('scroll', this.reflow, true);
      addEventListener('resize', this.reflow);
      (this.search || this.list).focus({ preventScroll: true });
      this.list.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' });
    }

    render() {
      const query = fold(this.query.trim());
      const current = nativeIndex.get.call(this.select);
      const rows = this.choices().filter(option => {
        const tags = (option.dataset.tags || '').split('|');
        const text = fold(`${option.textContent} ${option.dataset.sub || ''} ${option.dataset.search || ''}`);
        return (!this.tag || tags.includes(this.tag)) && (!query || text.includes(query));
      });
      this.list.innerHTML = rows.map(option => `<li role="option" id="${this.id}-o${option.index}" data-index="${option.index}" aria-selected="${option.index === current}"${option.disabled ? ' aria-disabled="true"' : ''} title="${option.textContent.trim().replace(/"/g, '&quot;')}"><span class="ss-label">${option.textContent.trim().replace(/</g, '&lt;')}</span>${option.dataset.sub ? `<span class="ss-sub" lang="${option.dataset.subLang || 'ar'}" dir="auto">${option.dataset.sub.replace(/</g, '&lt;')}</span>` : ''}<svg class="ss-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m6 12.5 4 4 8-9"/></svg></li>`).join('');
      this.pop.querySelector('.ss-empty').hidden = rows.length > 0;
      this.list.hidden = rows.length === 0;
      const keep = rows.some(option => option.index === this.activeIndex) ? this.activeIndex
        : rows.find(option => option.index === current)?.index ?? (query ? rows.find(option => !option.disabled)?.index : -1) ?? -1;
      this.setActive(keep, true);
      if (this.pop.isConnected) this.place();
    }

    place() {
      const pop = this.pop;
      if (!pop) return;
      const rect = this.trigger.getBoundingClientRect();
      const width = Math.max(rect.width, 200);
      pop.style.width = `${Math.min(width, innerWidth - 16)}px`;
      const height = pop.offsetHeight;
      const below = innerHeight - rect.bottom - 8, above = rect.top - 8;
      // Open upward only when the list does not fit below and there is more room above.
      const up = below < height + 6 && above > below;
      pop.classList.toggle('is-up', up);
      pop.style.top = `${Math.round(up ? Math.max(8, rect.top - height - 6) : rect.bottom + 6)}px`;
      const rtl = pop.dir === 'rtl';
      let left = rtl ? rect.right - pop.offsetWidth : rect.left;
      left = Math.min(Math.max(8, left), innerWidth - pop.offsetWidth - 8);
      pop.style.left = `${Math.round(left)}px`;
    }

    setActive(index, scroll) {
      this.activeIndex = index;
      const owner = this.search || this.list;
      this.list.querySelectorAll('.is-active').forEach(row => row.classList.remove('is-active'));
      const row = index >= 0 ? this.list.querySelector(`[data-index="${index}"]`) : null;
      if (!row) { owner.removeAttribute('aria-activedescendant'); return; }
      row.classList.add('is-active');
      owner.setAttribute('aria-activedescendant', row.id);
      if (scroll) row.scrollIntoView({ block: 'nearest' });
    }

    move(step) {
      const rows = [...this.list.querySelectorAll('[role=option]:not([aria-disabled=true])')];
      if (!rows.length) return;
      const at = rows.findIndex(row => Number(row.dataset.index) === this.activeIndex);
      const next = step === Infinity ? rows.length - 1 : step === -Infinity ? 0
        : Math.min(rows.length - 1, Math.max(0, (at < 0 ? (step > 0 ? -1 : rows.length) : at) + step));
      this.setActive(Number(rows[next].dataset.index), true);
    }

    choose(index) {
      const { select } = this;
      const changed = nativeIndex.get.call(select) !== index;
      nativeIndex.set.call(select, index);
      this.sync();
      this.close(true);
      if (changed) {
        select.dispatchEvent(new Event('input', { bubbles: true }));
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }

    close(focus = false) {
      if (!this.pop) return;
      document.removeEventListener('pointerdown', this.outside, true);
      removeEventListener('scroll', this.reflow, true);
      removeEventListener('resize', this.reflow);
      if (supportsPopover && this.pop.matches(':popover-open')) this.pop.hidePopover();
      this.pop.remove();
      this.pop = this.list = this.search = null;
      this.activeIndex = -1;
      this.trigger.setAttribute('aria-expanded', 'false');
      this.trigger.removeAttribute('aria-controls');
      this.wrap.classList.remove('is-open');
      if (active === this) active = null;
      if (focus) this.trigger.focus({ preventScroll: true });
    }

    /* ------------------------------------------------------------ keys */

    onTriggerKey(event) {
      if (['ArrowDown', 'ArrowUp', 'Enter', ' '].includes(event.key) || (event.altKey && event.key === 'ArrowDown')) {
        event.preventDefault();
        this.open();
        return;
      }
      // Type-ahead: start a search, or jump to the first option with that letter.
      if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey && /\S/.test(event.key)) {
        event.preventDefault();
        this.open();
        if (this.search) { this.search.value = event.key; this.query = event.key; this.render(); }
        else this.jump(event.key);
      }
    }

    jump(letter) {
      const key = fold(letter);
      const rows = [...this.list.querySelectorAll('[role=option]:not([aria-disabled=true])')];
      const at = rows.findIndex(row => Number(row.dataset.index) === this.activeIndex);
      const ordered = [...rows.slice(at + 1), ...rows.slice(0, at + 1)];
      const hit = ordered.find(row => fold(row.textContent.trim()).startsWith(key));
      if (hit) this.setActive(Number(hit.dataset.index), true);
    }

    onListKey(event) {
      const inSearch = event.target === this.search;
      switch (event.key) {
        case 'ArrowDown': event.preventDefault(); this.move(1); break;
        case 'ArrowUp': event.preventDefault(); this.move(-1); break;
        case 'PageDown': event.preventDefault(); this.move(VISIBLE_ROWS); break;
        case 'PageUp': event.preventDefault(); this.move(-VISIBLE_ROWS); break;
        case 'Home': if (!inSearch) { event.preventDefault(); this.move(-Infinity); } break;
        case 'End': if (!inSearch) { event.preventDefault(); this.move(Infinity); } break;
        case 'Enter':
          event.preventDefault();
          if (this.activeIndex >= 0) this.choose(this.activeIndex);
          break;
        case 'Escape': event.preventDefault(); event.stopPropagation(); this.close(true); break;
        case 'Tab': event.preventDefault(); this.close(true); break;
        default:
          if (!inSearch && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) this.jump(event.key);
      }
    }
  }

  function enhance(scope = document) {
    const found = scope.matches?.(selector) ? [scope] : [...(scope.querySelectorAll?.(selector) || [])];
    for (const select of found) {
      if (instances.has(select) || select.size > 1 || select.closest('[data-picker], [data-native-selects]')) continue;
      instances.set(select, new SmartSelect(select));
    }
  }

  let queued = false;
  const pending = new Set();
  new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) if (node.nodeType === 1) pending.add(node);
    if (queued || !pending.size) return;
    queued = true;
    queueMicrotask(() => {
      queued = false;
      for (const node of pending) if (node.isConnected) enhance(node);
      pending.clear();
    });
  }).observe(document.documentElement, { childList: true, subtree: true });

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => enhance());
  else enhance();

  window.DeepSproutSmartSelect = { enhance, rows: VISIBLE_ROWS, searchFrom: SEARCH_FROM };
})();
