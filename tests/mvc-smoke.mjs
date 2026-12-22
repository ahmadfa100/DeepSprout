#!/usr/bin/env node
// Smoke test for the MVC site. Start it first:  dotnet run --project src/DeepSprout.Web
// Checks public pages, anonymous challenges for protected pages, and local assets.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const web = join(root, 'src/DeepSprout.Web');
const base = process.env.BASE_URL ?? 'http://127.0.0.1:8765';
const routes = JSON.parse(await readFile(join(web, 'page-routes.json')));
const norm = (text) => text.replaceAll('\r\n', '\n');
const comparableView = text => norm(text)
  .replace(/^@addTagHelper[^\n]*\n/m, '')
  .replace(/ asp-append-version="true"/g, '')
  .replace(/((?:href|src)=")~\//g, '$1/')
  .replace(/\?v=[A-Za-z0-9_-]+(?=")/g, '');

const home = await fetch(new URL('/', base));
assert.equal(home.status, 200, 'home');
// Defense-in-depth headers on every page response, and no server banner.
assert.equal(home.headers.get('x-frame-options'), 'SAMEORIGIN', 'clickjacking protection');
assert.match(home.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/, 'frame-ancestors');
assert.equal(home.headers.get('x-content-type-options'), 'nosniff', 'nosniff');
assert.ok(home.headers.get('referrer-policy'), 'referrer policy');
assert.equal(home.headers.get('server'), null, 'no Server header');
// The browser practice catalog carries prompts and options but no answer keys, explanations or sources.
const catalog = await (await fetch(new URL('/src/data/practices.json', base))).json();
const questions = catalog.definitions.flatMap(definition => definition.questions ?? []);
assert.ok(questions.length > 100 && questions.every(question => question.prompt && question.options?.length), 'catalog questions');
assert.ok(questions.every(question => !('answer' in question) && !('explanation' in question) && !('sources' in question)), 'no answer keys');
const privateCatalog = await fetch(new URL('/App_Data/practices.json', base));
assert.equal(privateCatalog.status, 404, 'the server catalog is outside the public assets');
const homeView = norm(await readFile(join(web, 'Views/Home/Index.cshtml'), 'utf8')).replaceAll('@@', '@');
assert.equal(norm(await home.text()), homeView, 'home markup');

for (const { path: route, aliases = [] } of routes) {
  for (const alias of aliases) {
    const methods = ['login', 'register'].includes(route) ? ['GET', 'HEAD', 'POST'] : ['GET', 'HEAD'];
    for (const method of methods) {
      const response = await fetch(new URL(`/${alias}?from=bookmark`, base), { method, redirect: 'manual' });
      assert.equal(response.status, method === 'POST' ? 308 : 301, `${method} ${alias}`);
      assert.equal(response.headers.get('location'), `/${route}?from=bookmark`, `${method} ${alias}`);
    }
  }
}

const problems = [];
const checked = new Map();
async function exists(url) {
  const key = url.split('#')[0].split('?')[0];
  if (!checked.has(key)) {
    const response = await fetch(key);
    checked.set(key, response.status);
  }
  return checked.get(key);
}

for (const { path: route, view } of routes) {
  const protectedPage = route.startsWith('member/') || route === 'garden';
  let response = await fetch(new URL(`/${route}`, base), { redirect: 'manual' });
  if (route === 'admin') {
    assert.equal(response.status, 302, 'live Admin entry requires login');
    assert.match(response.headers.get('location') ?? '', /^\/login\?returnUrl=%2Fadmin$/i);
    for (const flag of ['demo','legacy']) {
      response = await fetch(new URL('/admin?'+flag+'=1', base), {redirect:'manual'});
      assert.equal(response.status, 302, 'legacy Admin flags require login');
    }
    continue;
  }
  if (protectedPage) {
    assert.equal(response.status, 302, route);
    assert.match(response.headers.get('location') ?? '', /^\/login\?returnUrl=/, route);
    continue;
  }
  if (route === 'partners') {
    assert.equal(response.status, 302, route);
    assert.equal(response.headers.get('location'), '/register?partner=true');
    continue;
  }
  assert.equal(response.status, route === 'not-found' ? 404 : 200, route);
  assert.match(response.headers.get('content-type') ?? '', /text\/html/, route);
  const rendered = norm(await response.text());
  const source = norm(await readFile(join(web, 'Views', `${view}.cshtml`), 'utf8')).replaceAll('@@', '@');
  if (route === 'login' || route === 'register') {
    assert.match(rendered, /name="__RequestVerificationToken"/, route);
    assert.match(rendered, /method="post"/, route);
  } else if (source.trim().startsWith('@await Html.PartialAsync("~/Views/Public/_LegalDocument.cshtml"')) {
    // Terms and Privacy render one shared legal layout from LegalDocument models.
    assert.match(rendered, /<title>[^<]+ — DeepSprout<\/title>/, route);
    assert.match(rendered, /<h1[^>]*>[^<]+<\/h1>/, route);
    assert.ok((rendered.match(/<section id="[a-z-]+" aria-labelledby=/g) ?? []).length >= 5, route + ' has legal sections');
  } else if (route === 'pricing') {
    // v5-lean-5: Pricing is rendered by BillingController.Pricing from SubscriptionPlans (Sandbox payments only).
    assert.match(rendered, /<h1>Premium<\/h1>/, route);
    assert.doesNotMatch(rendered, /Institution Growth|Active student enrollments/, 'visitors see personal plans');
    assert.match(rendered, /Card via Stripe[\s\S]*CliQ via JoPACC/, route);
    assert.match(rendered, /Sandbox/, route);
    assert.ok(rendered.includes('href="/register">Create a free account'), route);
    assert.ok(!rendered.includes('action="/billing/checkout"'), 'visitors get no checkout form');
  } else {
    let expected = source;
    if (route === 'workspaces') {
      expected = expected.replace('data-community-account="@(User.Identity?.IsAuthenticated == true ? "signed-in" : "guest")"', 'data-community-account="guest"')
        .replace('data-community-admin="@(ViewData["CommunityAdmin"])"', 'data-community-admin=""')
        .replace('data-representative="@(ViewData["RepresentativeName"])"', 'data-representative=""')
        .replace('data-individual="@(User.HasClaim("deepsprout:individual-workspace", "true") ? "yes" : "no")"', 'data-individual="no"');
    }
    assert.equal(comparableView(rendered), comparableView(expected), `Rendered markup differs from view: ${route}`);
  }

  const pageUrl = new URL(`/${route}`, base);
  for (const match of rendered.matchAll(/\b(?:href|src)\s*=\s*"([^"]+)"/g)) {
    const ref = match[1];
    if (/^(https?:|mailto:|tel:|data:|blob:|javascript:|#|\/\/)/i.test(ref) || ref.includes('{{') || ref.includes('${')) continue;
    const target = new URL(ref, pageUrl);
    if (target.origin !== pageUrl.origin) continue;
    const status = await exists(target.href);
    if (status >= 400) problems.push(`${route} -> ${ref} (${status})`);
  }
}

for (const path of ['/lab','/lab.html','/src/pages/member/lab/lab.html','/src/pages/member/lab/assessment.html?test=digital-habits']) {
  const retired = await fetch(new URL(path,base));
  assert.equal(retired.status,410,path);
  assert.match(await retired.text(),/DeepSprout Lab has been retired/);
}

const missing = await fetch(new URL('/no-such-page.html', base));
assert.equal(missing.status, 404);
assert.match(await missing.text(), /Page not found/);

if (problems.length) {
  console.error(`Broken local references (${problems.length}):\n` + problems.join('\n'));
  process.exit(1);
}
console.log(`MVC smoke passed: home, ${routes.length} routes, ${checked.size} unique local resources resolved, custom 404`);
