// Small helper for Azm API checks: signs in like tools/showcase/verify.mjs and calls /api/azm.
//   node --use-system-ca tools/azm-bench/azm-client.mjs sara.hassan@jomail.test "What should I do next today?" [page]
export const base = process.env.BASE ?? 'https://localhost:7461';
const password = process.env.SHOWCASE_PASSWORD ?? 'DeepSprout@2026!';

function cookiesFrom(response, jar = new Map()) {
  for (const line of response.headers.getSetCookie?.() ?? []) {
    const [pair] = line.split(';');
    const index = pair.indexOf('=');
    jar.set(pair.slice(0, index), pair.slice(index + 1));
  }
  return jar;
}
const header = jar => [...jar].map(([k, v]) => `${k}=${v}`).join('; ');

export async function login(email) {
  const page = await fetch(`${base}/login`, { redirect: 'manual' });
  const jar = cookiesFrom(page);
  const token = (await page.text()).match(/name="__RequestVerificationToken" type="hidden" value="([^"]+)"/)?.[1];
  const body = new URLSearchParams({ Email: email, Password: password, __RequestVerificationToken: token ?? '', ReturnUrl: '' });
  const response = await fetch(`${base}/login`, { method: 'POST', redirect: 'manual', body,
    headers: { cookie: header(jar), 'content-type': 'application/x-www-form-urlencoded' } });
  cookiesFrom(response, jar);
  const session = { jar, status: response.status };
  const status = await call(session, 'GET', '/api/azm/status');
  session.token = status.body?.requestToken;
  return session;
}

export async function call(session, method, path, body, type = 'application/json') {
  const headers = { accept: 'application/json', cookie: header(session.jar) };
  if (session.token) headers.RequestVerificationToken = session.token;
  if (body !== undefined) headers['content-type'] = type;
  const response = await fetch(base + path, { method, headers, redirect: 'manual',
    body: body === undefined ? undefined : type === 'application/json' ? JSON.stringify(body) : body });
  cookiesFrom(response, session.jar);
  const contentType = response.headers.get('content-type') ?? '';
  const result = contentType.includes('json') ? await response.json() : contentType.startsWith('audio') ? await response.arrayBuffer() : await response.text();
  return { status: response.status, body: result, type: contentType };
}

export async function chat(session, message, page = 'home', client = undefined, history = undefined) {
  const started = performance.now();
  const result = await call(session, 'POST', '/api/azm/chat', { message, page, client, history });
  return { ...result, ms: Math.round(performance.now() - started) };
}

if (process.argv[1]?.endsWith("azm-client.mjs")) {
  const [email, message, page] = process.argv.slice(2);
  const session = await login(email);
  const result = await chat(session, message, page ?? 'home');
  console.log(result.status, result.ms + 'ms');
  console.log(JSON.stringify(result.body, null, 2).slice(0, 4000));
}
