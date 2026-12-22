/**
 * Static wiring check for the member pages.
 *
 * Catches the failure modes that break a demo silently: a script reaching for
 * an element id the markup does not define, an <use href="#icon"> with no
 * matching <symbol>, and a src/href pointing at a file that is not there.
 */
const fs = require('node:fs');
const path = require('node:path');

// The site is one MVC project: page markup lives in Razor views, assets in wwwroot.
const web = path.resolve(__dirname, '../../src/DeepSprout.Web');
const root = path.join(web, 'wwwroot');
const routes = Object.fromEntries(JSON.parse(fs.readFileSync(path.join(web, 'page-routes.json'), 'utf8')).map(r => [r.path, r]));
const viewFile = page => path.join(web, 'Views', routes[page].view + '.cshtml');
const problems = [];
for (const route of ['lab.html', 'src/pages/member/lab/lab.html', 'src/pages/member/lab/assessment.html']) {
  if (routes[route]) problems.push(`Retired route is still in the active page catalog: ${route}`);
}

const pages = [
  'member/onboarding', 'member/starting-point', 'member/explore', 'member/profile',
  'member/weekly-review', 'member/activities', 'member/insights', 'member/community',
  'member/recovery-plan', '', 'garden', 'member/shield'
];

const matchAll = (text, pattern) => [...text.matchAll(pattern)].map(match => match[1]);

for (const page of pages) {
  if (!routes[page] || !fs.existsSync(viewFile(page))) {
    problems.push(`${page}: file is missing`);
    continue;
  }
  const sourceDir = path.dirname(routes[page].aliases.find(alias => alias.startsWith('src/')));
  const dir = path.dirname(page);
  const html = fs.readFileSync(viewFile(page), 'utf8').replaceAll('@@', '@');
  const baseHref = html.match(/<base\s+href="([^"]+)"/)?.[1] || './';
  const baseDir = path.resolve(root, dir, baseHref);

  const ids = new Set(matchAll(html, /\sid="([^"]+)"/g));
  const symbols = new Set(matchAll(html, /<symbol id="([^"]+)"/g));

  // Every local asset and script referenced by the page must exist.
  const refs = [
    ...matchAll(html, /\ssrc="([^"]+)"/g),
    ...matchAll(html, /<link[^>]+href="([^"]+)"/g)
  ].filter(ref => !/^(https?:)?\/\//.test(ref) && !ref.startsWith('data:'));

  // Root-absolute URLs ("/src/...") are served from wwwroot, not from the file system root.
  const local = ref => {
    const url = ref.replace(/^~\//, '/').split(/[?#]/)[0];
    return url.startsWith('/') ? path.join(root, url) : path.resolve(baseDir, url);
  };
  for (const ref of refs) {
    const target = local(ref);
    if (!fs.existsSync(target)) problems.push(`${page}: missing file "${ref}"`);
  }

  // Every icon reference must resolve to a symbol defined on the page.
  for (const use of matchAll(html, /<use href="#([^"]+)"/g)) {
    if (!symbols.has(use)) problems.push(`${page}: <use href="#${use}"> has no matching <symbol>`);
  }

  // Scripts the page loads from its own folder: check their element lookups.
  const scripts = matchAll(html, /<script src="([^"]+)"/g)
    .filter(src => !src.startsWith('http'));

  for (const script of scripts) {
    const file = local(script);
    if (!fs.existsSync(file)) continue;
    const code = fs.readFileSync(file, 'utf8');
    // Elements the script builds itself (for example a dialog) are valid lookups too.
    for (const id of matchAll(code, /\sid="([^"$]+)"/g)) ids.add(id);

    // Only check pages' own scripts — shared modules are used by many pages.
    if (!file.startsWith(path.resolve(root, sourceDir) + path.sep)) continue;

    for (const lookup of matchAll(code, /getElementById\('([^']+)'\)/g)) {
      if (!ids.has(lookup)) problems.push(`${page}: ${script} looks up #${lookup}, not in the markup`);
    }
    for (const lookup of matchAll(code, /querySelector(?:All)?\('#([a-zA-Z0-9-]+)'\)/g)) {
      if (!ids.has(lookup)) problems.push(`${page}: ${script} queries #${lookup}, not in the markup`);
    }
    for (const icon of matchAll(code, /href="#(i-[a-z-]+)"/g)) {
      if (!symbols.has(icon)) problems.push(`${page}: ${script} renders icon #${icon}, no matching <symbol>`);
    }
  }
}

if (problems.length) {
  console.error(`page-wiring: ${problems.length} problem(s)\n` + problems.map(p => `  - ${p}`).join('\n'));
  process.exit(1);
}
console.log(`page-wiring: ${pages.length} pages OK`);
