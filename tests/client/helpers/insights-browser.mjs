import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { once } from 'node:events';
import { basename, extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { seed } from '../../../src/DeepSprout.Web/wwwroot/src/workspaces/store.js';

const web = fileURLToPath(new URL('../../../src/DeepSprout.Web/', import.meta.url));
const publicRoot = resolve(web, 'wwwroot');
export const insightsPath = '/src/pages/member/insights/insights.html';
export const shieldPath = '/src/pages/member/shield/shield.html';
const contentTypes = {'.html':'text/html', '.css':'text/css', '.js':'text/javascript', '.json':'application/json',
  '.svg':'image/svg+xml', '.png':'image/png', '.webp':'image/webp', '.woff2':'font/woff2'};

// Render the existing layout-free Razor views and serve their actual assets. The demo has no SQL sign-in.
export async function serveInsights(baseline) {
  const views = {[insightsPath]:'Insights.cshtml', [shieldPath]:'Shield.cshtml'};
  const server = createServer(async (req, res) => {
    const path = new URL(req.url, 'http://localhost').pathname;
    const asset = resolve(publicRoot, '.' + path);
    try {
      if (path === '/src/data/practices.json') {
        // The app serves this catalog from App_Data (without answer keys); the page only needs titles and types.
        res.writeHead(200, {'Content-Type':'application/json'}).end(await readFile(join(web, 'App_Data', 'practices.json')));
      } else if (views[path]) {
        const view = baseline && path === insightsPath ? join(baseline, views[path]) : join(web, 'Views', 'Member', views[path]);
        const html = await readFile(view, 'utf8');
        res.writeHead(200, {'Content-Type':'text/html'}).end(html.replaceAll('@@', '@'));
      } else if (asset.startsWith(publicRoot + sep)) {
        const original = baseline && (/\/(insights|account)\.js$/.test(path) || /\/insights(-redesign)?\.css$/.test(path));
        const body = await readFile(original ? join(baseline, basename(asset)) : asset);
        res.writeHead(200, {'Content-Type':contentTypes[extname(asset)] || 'application/octet-stream'}).end(body);
      } else res.writeHead(404).end();
    } catch { res.writeHead(404).end(); }
  });
  server.listen(8897, '127.0.0.1');
  await once(server, 'listening');
  return { origin:'http://127.0.0.1:8897', close:() => new Promise(resolve => server.close(resolve)) };
}

export async function demoAccount(context) {
  const graph = seed();
  graph.session.personId = 'p-ahmad';
  await context.addInitScript(graph => {
    if (location.origin === 'http://127.0.0.1:8897' && !localStorage.getItem('deepsprout-ecosystem-demo-v1')) {
      localStorage.setItem('deepsprout-ecosystem-demo-v1', JSON.stringify(graph));
    }
  }, graph);
}
