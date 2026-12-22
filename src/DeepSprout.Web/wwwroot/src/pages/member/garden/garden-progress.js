const language = document.documentElement.lang || 'en';
const number = new Intl.NumberFormat(language);
const dateFormat = new Intl.DateTimeFormat(language, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const rangeFormat = new Intl.DateTimeFormat(language, {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC'
});
const dayMs = 24 * 60 * 60 * 1000;
const icons = {
  depth: '<path d="M16 7c-4-3-9-3-13-2v19c5-1 10 0 13 3 3-3 8-4 13-3V5c-4-1-9-1-13 2Zm0 0v20"/>',
  listening: '<path d="M5 18v-3a11 11 0 0 1 22 0v3M5 17h4a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-9Zm22 0h-4a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h2a2 2 0 0 0 2-2v-9Z"/>',
  'visual-observation': '<path d="m6 25 2-7L23 3l6 6-15 15-8 1Zm12-17 6 6M6 25l7-2"/>',
  'digital-judgment': '<circle cx="16" cy="18" r="11"/><path d="M16 7V3m-5 0h10m-5 15 4-5m7-4 2-2"/>'
};

const escape = value => String(value).replace(/[&<>"']/g, character =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
const icon = family => '<span class="garden-practice-icon"><svg viewBox="0 0 32 32" aria-hidden="true">' +
  icons[family] + '</svg></span>';
const localDateKey = (formatter, date) => {
  const parts = Object.fromEntries(formatter.formatToParts(date).map(part => [part.type, part.value]));
  return parts.year + '-' + parts.month + '-' + parts.day;
};

export function showLearningProgress(recovery, families) {
  const section = document.getElementById('garden-progress');
  if (!section) return;
  const familyNames = new Map(families);
  const dayFormat = new Intl.DateTimeFormat('en', {
    timeZone: recovery?.timeZone ?? 'Asia/Amman', year: 'numeric', month: '2-digit', day: '2-digit'
  });
  const records = (recovery?.activities?.history ?? [])
    .filter(row => row.status === 'Completed' && row.result?.completedAt && !row.legacy && familyNames.has(row.activityType))
    .map(row => ({ ...row, completed: new Date(row.result.completedAt) }))
    .filter(row => Number.isFinite(row.completed.getTime()))
    .map(row => ({ ...row, day: localDateKey(dayFormat, row.completed) }))
    .filter(row => row.day <= recovery.today)
    .sort((a, b) => b.completed - a.completed);
  showRecent(section, records, familyNames);

  const cycle = recovery?.activatedAtUtc && recovery.startsOn && recovery.endsOn
    ? recovery : recovery?.history?.find(item => item.startsOn && item.endsOn);
  if (cycle) {
    const start = new Date(cycle.startsOn);
    const end = new Date(cycle.endsOn);
    const days = (end - start) / dayMs + 1;
    if (days > 0) showCalendar(section, start, end, days, recovery.today, records, families);
  }
  section.querySelector('#garden-progress-empty').hidden = !section.querySelector('#garden-activity-card').hidden;
  section.hidden = false;
}

function showRecent(section, records, familyNames) {
  const recent = section.querySelector('#garden-recent-list');
  recent.innerHTML = records.slice(0, 3).map(row => {
    const { activityType, title, day, result } = row;
    const score = number.format(result.correctCount) + '/' + number.format(result.questionCount) + ' correct';
    return '<li data-family="' + activityType + '"><span class="garden-recent-family">' + icon(activityType) +
      '<strong>' + escape(familyNames.get(activityType)) + '</strong></span><span class="garden-recent-exercise">' +
      escape(title) + '</span><span class="garden-recent-score">' + score + '</span><time datetime="' + day + '">' +
      dateFormat.format(new Date(day)) + '</time></li>';
  }).join('');
  recent.hidden = !records.length;
  section.querySelector('#garden-recent-empty').hidden = Boolean(records.length);
}

function showCalendar(section, start, end, days, today, records, families) {
  const range = section.querySelector('#garden-progress-range');
  range.textContent = rangeFormat.formatRange(start, end);
  range.hidden = false;
  section.querySelector('#garden-activity-title').textContent = 'Activity over ' + number.format(days) + ' days';
  const completions = new Map();
  for (const record of records) {
    const key = record.activityType + '/' + record.day;
    completions.set(key, (completions.get(key) ?? 0) + 1);
  }

  const dates = Array.from({ length: days }, (_, index) => ({
    date: new Date(start.getTime() + index * dayMs).toISOString().slice(0, 10),
    number: index + 1,
    week: Math.floor(index / 7) + 1,
    first: index % 7 === 0
  }));
  const weeks = dates.filter(day => day.first);
  const columns = weeks.map((day, index) => ({
    week: day.week, span: Math.min(7, days - index * 7)
  }));
  const weekHeaders = columns.map(({ week, span }) => '<th scope="colgroup" colspan="' + span +
    '"><span>Week ' + number.format(week) + '</span></th>').join('');
  const dayAttributes = day => (day.first ? ' data-week-start' : '') +
    (day.date === today ? ' data-today' : '');
  const table = section.querySelector('.garden-activity-grid');
  section.querySelector('#garden-activity-card').hidden = false;

  const small = matchMedia('(max-width: 960px)');
  const picker = section.querySelector('#garden-activity-week');
  picker.replaceChildren(...weeks.map(day => new Option('Week ' + number.format(day.week), day.week)));
  picker.value = dates.find(day => day.date === today)?.week ?? (today < dates[0].date ? 1 : weeks.length);
  function showWeek() {
    picker.parentElement.hidden = !small.matches || weeks.length < 2;
    const visibleDates = small.matches ? dates.filter(day => day.week === Number(picker.value)) : dates;
    const visibleColumns = small.matches ? columns.filter(group => group.week === Number(picker.value)) : columns;
    const dateHeaders = visibleDates.map(day => '<th scope="col"' + dayAttributes(day) + '><time datetime="' +
      day.date + '"' + (day.date === today ? ' aria-current="date"' : '') + '><span class="garden-sr-only">' +
      rangeFormat.format(new Date(day.date)) + ', day </span>' + number.format(day.number) + '</time></th>').join('');
    const rows = families.map(([family, title]) => {
      const cells = visibleDates.map(day => {
        const count = completions.get(family + '/' + day.date) ?? 0;
        const state = count ? 'completed' : day.date > today ? 'upcoming' : 'empty';
        const label = count ? number.format(count) + (count === 1 ? ' completed practice' : ' completed practices')
          : state === 'upcoming' ? 'Upcoming' : 'No activity';
        return '<td' + dayAttributes(day) + ' title="' + label + '"><span class="garden-activity-mark" data-state="' +
          state + '" aria-hidden="true"></span><span class="garden-sr-only">' + label + '</span></td>';
      }).join('');
      return '<tr data-family="' + family + '"><th scope="row"><span class="garden-activity-family">' +
        icon(family) + '<span>' + escape(title) + '</span></span></th>' + cells + '</tr>';
    }).join('');
    const header = small.matches ? '<tr><td class="garden-activity-name"></td>' :
      '<tr class="garden-activity-weeks"><td rowspan="2"></td>' + weekHeaders + '</tr><tr>';
    table.innerHTML = '<colgroup><col class="garden-activity-name"></colgroup>' +
      visibleColumns.map(({ span }) => '<colgroup span="' + span + '"></colgroup>').join('') +
      '<thead>' + header + dateHeaders + '</tr></thead><tbody>' + rows + '</tbody>';
  }
  picker.addEventListener('change', showWeek);
  small.addEventListener('change', showWeek);
  showWeek();
}
