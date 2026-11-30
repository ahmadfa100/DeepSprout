export async function outdoorRequest(path, method = 'GET', body) {
  const headers = {Accept:'application/json'};
  if (method !== 'GET') {
    const session = await fetch('/account/session', {cache:'no-store',redirect:'manual'});
    if (!session.ok) throw new Error('Sign in again to continue.');
    headers.RequestVerificationToken = (await session.json()).requestToken;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
  }
  const result = await fetch('/api/outdoor-activities'+path, {method,headers,cache:'no-store',
    body:body === undefined ? undefined : JSON.stringify(body)});
  if (result.ok) return result.json();
  if (result.status === 401 || result.status === 403) throw new Error('Your current account cannot access this activity.');
  if (result.status === 404) throw new Error('This activity or booking is unavailable.');
  const type = result.headers.get('content-type') || '';
  if (result.status < 500 && type.includes('text/plain')) throw new Error(await result.text());
  if (result.status < 500 && type.includes('json')) {
    const error = await result.json();
    if (typeof error === 'string') throw new Error(error);
    if (error.errors) throw new Error(Object.values(error.errors).flat().join(' '));
  }
  throw new Error('Outdoor Activity records could not be saved or loaded. Try again.');
}
