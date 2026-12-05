export async function workspaceRequest(path, payload, method = payload === undefined ? 'GET' : 'POST', responseType = 'json') {
  const headers = {Accept:responseType === 'blob' ? 'text/csv' : 'application/json'};
  if (payload !== undefined) {
    const session = await fetch('/account/session',{cache:'no-store',redirect:'manual'});
    if (!session.ok) throw Object.assign(new Error('Sign in again to continue.'),{status:session.status});
    headers.RequestVerificationToken = (await session.json()).requestToken;
    if (!(payload instanceof FormData)) headers['Content-Type'] = 'application/json';
  }
  const response = await fetch(path,{cache:'no-store',headers,method,
    body:payload === undefined || payload instanceof FormData ? payload : JSON.stringify(payload)});
  if (response.status === 204) return null;
  if (response.ok && responseType === 'blob') {
    if (!/^text\/csv(?:;|$)/i.test(response.headers.get('content-type') || ''))
      throw new Error('The server did not return a CSV file.');
    return response.blob();
  }
  if (response.ok) return response.json();
  if (response.status === 401) throw Object.assign(new Error('Sign in again to continue.'),{status:401});
  if (response.status === 404) throw new Error('This record or Initiative is unavailable to your account.');
  const type = response.headers.get('content-type') || '';
  if (response.status < 500 && type.includes('text/plain')) throw new Error(await response.text());
  if (response.status < 500 && type.includes('json')) {
    const problem = await response.json();
    if (typeof problem === 'string') throw new Error(problem);
    if (problem.errors) throw new Error(Object.values(problem.errors).flat().join(' '));
  }
  if (response.status === 403) throw Object.assign(new Error('This action is unavailable to your account.'),{status:403});
  throw new Error('The record could not be loaded or saved. Try again.');
}
