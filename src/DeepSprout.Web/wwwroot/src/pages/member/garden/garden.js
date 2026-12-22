import { createGardenScene, groveStyles, plantingSites, rewardSites } from './garden-scene.js';
import { showLearningProgress } from './garden-progress.js';

const byId = id => document.getElementById(id);
const accountApi = window.DeepSproutAccount;
const number = new Intl.NumberFormat(document.documentElement.lang);
const plural = (count, name, pluralName = name + 's') =>
  number.format(count) + ' ' + (count === 1 ? name : pluralName);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
const entranceKey = 'deepsprout-garden-entrance-v3';
const hits = byId('garden-trees');
const detail = byId('garden-tip');
const legend = byId('garden-next');
const canvas = byId('garden-canvas');
const picker = byId('garden-object');
const hint = byId('garden-hint');
const replay = byId('garden-replay');
const plotPrevious = byId('garden-prev');
const plotNext = byId('garden-forward');
const plotInput = byId('garden-plot-number');
const stageNames = ['Not started', 'Sprout', 'Sapling', 'Young tree', 'Full tree'];
const families = [
  ['depth', 'Depth Practice'],
  ['listening', 'Listening & Recall'],
  ['visual-observation', 'Visual Observation & Analysis'],
  ['digital-judgment', 'Reasoning & Digital Judgment']
];
const symbols = {
  round: '<path d="M8 15a4 4 0 0 1-1-7 5 5 0 0 1 10 0 4 4 0 0 1-1 7zM12 15v6m-3 0h6"/>',
  tapered: '<path d="M12 3 5 15q7 4 14 0L12 3Zm0 14v4m-3 0h6"/>',
  flowering: '<circle cx="12" cy="11" r="2"/><path d="M10 9c-6-3-5 5 0 4-3 6 5 6 4 0 6 1 6-7 0-4 3-5-5-6-4 0Zm2 8v4"/>',
  lobed: '<path d="M8 16a4 4 0 0 1-3-6 4 4 0 0 1 5-4 4 4 0 0 1 7 3 4 4 0 0 1-1 7zM12 16v5m-3 0h6m-1-10 2 2m0-2-2 2"/>',
  flower: '<path d="M12 13v8m0-3c-3-3-6-3-7-2 1 3 4 4 7 3m0-4c3-3 6-3 7-2-1 3-4 4-7 3"/><path d="M12 12c-3 0-6-2-6-5a2.5 2.5 0 0 1 4-2 2.5 2.5 0 0 1 4 0 2.5 2.5 0 0 1 4 2c0 3-3 5-6 5Z"/>',
  rabbit: '<path d="M8 10C4 6 5 3 6 3s4 2 5 6c0-4 1-7 3-7s2 4 0 8c4 3 3 9-3 9-3 0-6-2-6-4s1-4 3-5Z"/><circle cx="9" cy="14" r=".7"/><circle cx="14" cy="14" r=".7"/>',
  birdhouse: '<path d="m4 10 8-6 8 6m-14 0v8h12v-8m-6 8v4"/><circle cx="12" cy="13" r="2"/>'
};

const icon = name => '<svg viewBox="0 0 24 24" aria-hidden="true">' + symbols[name] + '</svg>';
const arrow = '<svg class="garden-arrow" viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6"/></svg>';
const plotCapacity = plantingSites.length;
let data;
let scene;
let plot = 0;
let plotCount = 1;
let currentItems = [];
let buttons = new Map();
let selected;
let selectionControl;

function projectButtons(placements) {
  for (const placement of placements) {
    const button = buttons.get(placement.key);
    if (!button) continue;
    button.style.left = placement.x + 'px';
    button.style.top = placement.y + 'px';
    button.style.width = Math.max(32, placement.width * 0.92) + 'px';
    button.style.height = Math.max(32, placement.height * 0.92) + 'px';
    button.style.zIndex = placement.depth;
  }
}

function showLegend() {
  const plants = data.types.reduce((total, grove) => total + grove.plants.length, 0);
  const records = data.types.reduce((total, grove) => total + grove.sources.length, 0);
  const totals = byId('garden-totals');
  totals.innerHTML = '<div><dt>Plants earned</dt><dd>' + number.format(plants) +
    '</dd></div><div><dt>Qualifying activities</dt><dd>' + number.format(records) + '</dd></div>';
  totals.hidden = false;

  const rewards = [
    ['flower', 'Routine flowers', data.flowers.length, 'Self-reported routine days'],
    ['rabbit', 'Attendance rabbits', data.rabbits.length, 'Verified attendance'],
    ['birdhouse', 'Camp birdhouse', data.birdhouses.length, 'Verified camp completion']
  ];
  legend.innerHTML = '<h2 id="garden-legend-title">The groves</h2><ul class="garden-kinds-list">' +
    data.types.map((grove, index) => {
      const style = groveStyles[index];
      const summary = grove.plants.length
        ? plural(grove.plants.length, 'plant') + ' · ' + plural(grove.sources.length, 'activity', 'activities')
        : 'No qualifying activity yet';
      return '<li class="garden-kind" data-kind="' + grove.id + '"><span class="garden-symbol" style="--grove:' + style.color +
        '">' + icon(style.shape) + '</span><span><b>' + esc(grove.title) + '</b><small>' + summary + '</small></span></li>';
    }).join('') + '</ul><h3>Special rewards</h3><ul class="garden-rewards">' + rewards.map(([kind, title, count, source]) =>
    '<li><span class="garden-reward-icon garden-reward-icon--' + kind + '">' + icon(kind) +
    '</span><span><b>' + title + '</b><small>' + source + '</small></span><span class="garden-reward-count">' +
    number.format(count) + '</span></li>').join('') + '</ul>';
  legend.hidden = false;
}

function plotItems() {
  const start = plot * plotCapacity;
  const trees = data.types.flatMap((grove, groveIndex) =>
    grove.plants.slice(start, start + plotCapacity).map((plant, index) => {
      const [localX, localZ] = plantingSites[index];
      const style = groveStyles[groveIndex];
      const previous = data.policy.treeSteps[plant.stage - 1];
      const next = data.policy.treeSteps[plant.stage];
      return {
        ...plant, kind: 'tree', style, grove, x: style.x + localX, z: style.z + localZ,
        key: grove.id + ':' + plant.number,
        label: grove.title + ' tree ' + number.format(plant.number) + ', ' + data.policy.stageNames[plant.stage],
        fraction: next ? (plant.sourceCount - previous) / (next - previous) : 0
      };
    }));
  if (plot > 0) return trees;
  const rewards = [
    ['flower', data.flowers, (_record, index) => 'Flower, ' + data.policy.flowerAt[index] + '-day Offline Routine milestone'],
    ['rabbit', data.rabbits, record => 'Rabbit, ' + record.title],
    ['birdhouse', data.birdhouses, record => 'Birdhouse, ' + record.title]
  ];
  return trees.concat(rewards.flatMap(([kind, records, label]) => records.map((record, index) => {
    const [x, z] = rewardSites[kind][index];
    return { kind, index, x, z, record, key: record.key, label: label(record, index) };
  })));
}

function changePlot(next) {
  plot = next;
  clearSelection();
  currentItems = plotItems();
  const options = [new Option('Inspect a plant or reward', '')];
  const hitButtons = currentItems.map(item => {
    options.push(new Option(item.label, item.key));
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'garden-hit';
    button.setAttribute('aria-label', item.label);
    button.setAttribute('aria-controls', detail.id);
    button.setAttribute('aria-pressed', 'false');
    button.title = item.label;
    button.addEventListener('click', () => selectItem(item, button));
    return [item.key, button];
  });
  buttons = new Map(hitButtons);
  hits.replaceChildren(...buttons.values());
  hits.hidden = !scene || !currentItems.length;
  picker.replaceChildren(...options);
  byId('garden-inspect').hidden = !currentItems.length;
  byId('garden-pagination').hidden = plotCount === 1;
  plotInput.value = plot + 1;
  plotInput.max = plotCount;
  byId('garden-plot-total').textContent = 'of ' + number.format(plotCount);
  byId('garden-plot').textContent = 'Plot ' + number.format(plot + 1) + ' of ' + number.format(plotCount);
  plotPrevious.setAttribute('aria-disabled', String(plot === 0));
  plotNext.setAttribute('aria-disabled', String(plot + 1 === plotCount));
  hint.textContent = currentItems.length ? 'Select a plant or reward to explore its evidence.'
    : 'Your first qualifying practice will plant a sprout here.';
  replay.hidden = !scene || reducedMotion.matches || !currentItems.length;
  scene?.show(currentItems);

  const growth = data.types.map(grove => grove.title + ': ' +
    plural(currentItems.filter(item => item.grove === grove).length, 'plant')).join(', ');
  canvas.setAttribute('aria-label', 'Garden plot ' + number.format(plot + 1) + '. ' + growth + '. ' +
    plural(plot ? 0 : data.flowers.length, 'flower') + ', ' + plural(plot ? 0 : data.rabbits.length, 'rabbit') + ', ' +
    plural(plot ? 0 : data.birdhouses.length, 'birdhouse') + '.');
}

function evidenceList(records) {
  return '<ol class="garden-evidence">' + records.map(record =>
    '<li><b>' + esc(record.title) + '</b><small>' + esc(record.detail) + '</small><small>' +
    esc(record.source) + ' · <time datetime="' + esc(record.on) + '">' +
    esc(accountApi.format.date(record.on, { year: true })) + '</time></small></li>').join('') + '</ol>';
}

function treeDetails(item) {
  const { grove, number: position, stage, sourceOffset, sourceCount } = item;
  const { treeSteps, stageNames: names } = data.policy;
  const capacity = treeSteps.at(-1);
  const next = treeSteps[stage];
  const remaining = next - sourceCount;
  const records = grove.sources.slice(sourceOffset, sourceOffset + sourceCount);
  const progress = next
    ? '<p class="garden-progress-label"><span>Next stage · ' + esc(names[stage + 1]) + '</span><b>' +
      number.format(sourceCount) + ' / ' + number.format(next) + '</b></p><progress aria-label="Progress to ' +
      esc(names[stage + 1]) + '" value="' + sourceCount + '" max="' + next + '"></progress><p>' +
      plural(remaining, 'more qualifying activity', 'more qualifying activities') + ' to reach ' + esc(names[stage + 1]) + '.</p>'
    : '<p>This tree is complete. Each new batch of qualifying activities grows another tree.</p>';
  return '<p class="garden-detail-kicker">Tree ' + number.format(position) + ' · ' + esc(names[stage]) +
    '</p><h2 tabindex="-1">' + esc(grove.title) + '</h2><p><b>' + number.format(sourceCount) + ' of ' +
    number.format(capacity) + '</b> qualifying activities in this tree.</p>' + progress +
    '<details><summary>View activity evidence' + arrow + '</summary>' + evidenceList(records) + '</details>';
}

function rewardDetails(item) {
  const { kind, index, record } = item;
  const title = { flower: 'Routine flower', rabbit: 'Attendance rabbit', birdhouse: 'Camp birdhouse' }[kind];
  const meaning = {
    flower: 'You marked your Offline Routine done on ' + number.format(data.policy.flowerAt[index]) + ' distinct dates.',
    rabbit: 'An authorized Supervisor or Institution representative verified your attendance.',
    birdhouse: 'Your Institution verified that you met the camp’s completion criteria.'
  };
  return '<p class="garden-detail-kicker">Special reward</p><h2 tabindex="-1">' + title + '</h2><p>' +
    meaning[kind] + '</p>' + evidenceList([record]);
}

function selectItem(item, control) {
  if (!item) {
    clearSelection();
    return;
  }
  selected?.setAttribute('aria-pressed', 'false');
  selected = buttons.get(item.key);
  selected?.setAttribute('aria-pressed', 'true');
  selectionControl = control;
  picker.value = item.key;
  scene?.select(item.key);
  detail.innerHTML = (item.kind === 'tree' ? treeDetails(item) : rewardDetails(item)) +
    '<button type="button" class="garden-detail-close" aria-label="Close details">×</button>';
  detail.hidden = false;
  detail.querySelector('button').addEventListener('click', () => clearSelection(true));
  detail.querySelector('h2').focus({ preventScroll: true });
  if (detail.getBoundingClientRect().bottom > window.innerHeight) detail.scrollIntoView({ block: 'nearest' });
}

function clearSelection(restore = false) {
  selected?.setAttribute('aria-pressed', 'false');
  selected = null;
  detail.hidden = true;
  picker.value = '';
  scene?.select(null);
  if (restore) selectionControl?.focus();
  selectionControl = null;
}

function demoGarden(account) {
  const journal = account.practiceGarden();
  const repo = window.DeepSproutRepo;
  const person = repo?.me();
  const hasDemo = person && repo.selectors.hasPersonalGarden(repo.read(), person.id);
  const shared = hasDemo ? repo.selectors.personalGardenEffects(repo.read(), person.id) : [];
  const policy = journal.policy;
  const capacity = policy.treeSteps.at(-1);
  const ids = ['depth', 'listening', 'practical', 'protected-work'];
  const order = (a, b) => a.on.localeCompare(b.on) || (a.key < b.key ? -1 : Number(a.key > b.key));
  const types = families.map(([id, title], index) => {
    const browserSources = journal.types.find(type => type.id === ids[index])?.sources ?? [];
    const sharedSources = shared.filter(row => row.effect === 'tree' && row.type === ids[index])
      .map(row => ({ ...row, source: 'Demo Coach-approved task' }));
    const sources = [...new Map(browserSources.concat(sharedSources).map(row => [row.key, row])).values()].sort(order);
    const plants = [];
    for (let offset = 0; offset < sources.length; offset += capacity) {
      const sourceCount = Math.min(capacity, sources.length - offset);
      plants.push({ number: plants.length + 1, stage: policy.treeSteps.filter(step => sourceCount >= step).length,
        sourceOffset: offset, sourceCount });
    }
    return { id, title, sources, plants };
  });
  const flowers = policy.flowerAt.filter(days => journal.routineDays.length >= days).map(days => ({
    key: 'routine-flower:' + days, on: journal.routineDays[days - 1], title: 'Offline Routine',
    detail: days + ' routine days', source: 'Demo self-reported check-ins'
  }));
  return { types, policy, flowers,
    rabbits: shared.filter(row => row.effect === 'rabbit').slice(0, policy.maxRabbits)
      .map(row => ({ ...row, source: 'Demo attendance record' })),
    birdhouses: shared.filter(row => row.effect === 'birdhouse').slice(0, 1)
      .map(row => ({ ...row, source: 'Demo camp completion' })) };
}

async function loadGroupGardens() {
  const host = byId('garden-initiative-links');
  try {
    const response = await fetch('/api/initiative-student', { cache: 'no-store' });
    if (!response.ok) throw new Error('Group Gardens are unavailable.');
    const { memberships } = await response.json();
    const entries = [...new Map(memberships.filter(row => row.canAccess).map(row => [row.initiativeId, row])).values()];
    if (!entries.length) return;
    host.innerHTML = '<strong>Group Gardens</strong> ' + entries.map(row =>
      '<a href="/workspaces?partner=live#/student/garden?initiative=' + encodeURIComponent(row.initiativeId) +
      '">' + esc(row.title) + '</a>').join(' · ');
    host.hidden = false;
  } catch {
    host.textContent = 'Group Garden links could not be loaded.';
    host.hidden = false;
  }
}

function loadDemoGroupGardens() {
  const repo = window.DeepSproutRepo;
  const person = repo?.me();
  if (!person) return;
  const entries = repo.selectors.myInitiatives(repo.read(), person.id)
    .filter(row => ['Accepted', 'Completed', 'Suspended'].includes(row.admission.status));
  if (!entries.length) return;
  const host = byId('garden-initiative-links');
  host.innerHTML = '<strong>Demo Group Gardens</strong> ' + entries.map(row =>
    '<a href="/workspaces#/student/garden?initiative=' + encodeURIComponent(row.initiative.id) +
    '">' + esc(row.initiative.title) + '</a>').join(' · ');
  host.hidden = false;
}

async function start() {
  const account = await accountApi.load();
  const authenticated = account.serverAuthenticated();
  if (authenticated) showLearningProgress(account.serverRecovery(), families);
  const params = new URLSearchParams(location.search);
  const demo = !authenticated && (params.get('account') === 'demo' || params.get('demo') === '1' ||
    Boolean(window.DeepSproutRepo?.me()));
  byId('garden-demo').hidden = !demo;
  data = authenticated ? await account.readPersonalGarden() : demo ? demoGarden(account) : {
    types: families.map(([id, title]) => ({ id, title, plants: [], sources: [] })),
    policy: { treeSteps: [1, 3, 7, 12], stageNames, flowerAt: [3, 10, 21] },
    flowers: [], rabbits: [], birdhouses: []
  };
  plotCount = Math.max(1, ...data.types.map(grove => Math.ceil(grove.plants.length / plotCapacity)));
  const requestedPlot = Number(params.get('plot'));
  plot = Number.isSafeInteger(requestedPlot) ? Math.min(plotCount - 1, Math.max(0, requestedPlot - 1)) : 0;

  try {
    scene = createGardenScene(canvas, projectButtons);
  } catch (error) {
    console.warn('The 3D Garden is unavailable.', error);
  }
  canvas.dataset.rendering = scene ? 'webgl' : 'list';
  if (!scene) {
    const message = byId('garden-scene-message');
    message.textContent = '3D view is unavailable on this device. Use the list below to inspect your garden.';
    message.hidden = false;
    canvas.setAttribute('aria-hidden', 'true');
  }
  function goToPlot(next) {
    if (next < 0 || next >= plotCount) return;
    const url = new URL(location.href);
    if (next === 0) url.searchParams.delete('plot');
    else url.searchParams.set('plot', next + 1);
    history.replaceState(history.state, '', url);
    changePlot(next);
    animateSavedGrowth();
  }
  function animateSavedGrowth() {
    // Session storage remembers only how the entrance was shown. SQL still supplies all growth.
    const key = entranceKey + ':' + (authenticated ? 'member:' + account.id : 'demo') + ':' + plot;
    try {
      const previous = JSON.parse(sessionStorage.getItem(key)) ?? {};
      const visible = Object.fromEntries(currentItems.map(item => [item.key, item.sourceCount ?? 1]));
      sessionStorage.setItem(key, JSON.stringify(visible));
      if (scene && !reducedMotion.matches) {
        const changed = new Set(currentItems.filter(item => visible[item.key] > (previous[item.key] ?? 0)).map(item => item.key));
        scene.playEntrance(changed);
      }
    } catch { /* Entrance is optional when session storage is inaccessible. */ }
  }
  plotPrevious.addEventListener('click', () => goToPlot(plot - 1));
  plotNext.addEventListener('click', () => goToPlot(plot + 1));
  byId('garden-jump').addEventListener('submit', event => {
    event.preventDefault();
    goToPlot(plotInput.valueAsNumber - 1);
  });
  picker.addEventListener('change', () => selectItem(currentItems.find(item => item.key === picker.value), picker));
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !detail.hidden) clearSelection(true);
  });
  replay.addEventListener('click', () => scene?.playEntrance());
  reducedMotion.addEventListener('change', () => {
    replay.hidden = reducedMotion.matches || !currentItems.length || !scene;
    if (reducedMotion.matches) scene?.stopEntrance();
  });
  showLegend();
  changePlot(plot);
  if (authenticated) loadGroupGardens();
  else if (demo) loadDemoGroupGardens();
  animateSavedGrowth();
}

start().catch(error => {
  console.error(error);
  legend.hidden = false;
  legend.setAttribute('role', 'alert');
  legend.textContent = 'Your garden couldn’t be loaded. Refresh the page to try again.';
  hint.textContent = '';
  canvas.setAttribute('aria-label', 'Garden unavailable');
});
