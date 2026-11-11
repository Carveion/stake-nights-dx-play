/**
 * `npm start` → http://localhost:3000
 * Static server for the game folder (zero dependencies) plus, when the
 * `socket.io` package is installed (`npm install`), the online room server
 * (net/socket-server.js). Offline play never needs the server: index.html
 * works from file://, and nothing in the offline bundle loads online code.
 * Env: PORT (default 3000), HOST (default 0.0.0.0), ONLINE=0 to disable online rooms.
 */
import { createServer } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

/**
 * Map a URL path to a file inside ROOT, or null if it escapes ROOT or points into node_modules.
 * @param {string} urlPath
 * @returns {string|null}
 */
export function resolvePath(urlPath) {
  let decoded;
  try { decoded = decodeURIComponent(urlPath.split('?')[0].split('#')[0]); } catch (e) { return null; }
  if (decoded.includes('\0')) return null;
  const rel = normalize(decoded).replace(/^([/\\])+/, '');
  if (rel.split(/[/\\]/)[0] === 'node_modules') return null;
  const abs = resolve(ROOT, rel);
  if (abs !== ROOT && !abs.startsWith(ROOT + sep)) return null;
  return abs;
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end(body);
}

/** Static file handler. */
export function serveStatic(req, res) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, 'Method not allowed');
  let file = resolvePath(req.url || '/');
  if (!file) return send(res, 403, 'Forbidden');
  let st;
  try {
    st = statSync(file);
    if (st.isDirectory()) { file = join(file, 'index.html'); st = statSync(file); }
  } catch (e) {
    return send(res, 404, 'Not found');
  }
  if (!st.isFile()) return send(res, 404, 'Not found');
  res.writeHead(200, {
    'Content-Type': MIME[extname(file).toLowerCase()] || 'application/octet-stream',
    'Content-Length': st.size,
    'Cache-Control': 'no-cache',
  });
  if (req.method === 'HEAD') return res.end();
  createReadStream(file).pipe(res);
}

/**
 * Start the server.
 * @param {{ port?: number, host?: string, online?: boolean, onlineOpts?: object, quiet?: boolean }} [opts]
 * @returns {Promise<{ server: import('node:http').Server, port: number, online: object|null, close: () => Promise<void> }>}
 */
export async function startServer(opts = {}) {
  const port = opts.port === undefined ? (Number(process.env.PORT) || 3000) : opts.port;
  const host = opts.host || process.env.HOST || '0.0.0.0';
  const wantOnline = opts.online === undefined ? process.env.ONLINE !== '0' : opts.online;
  const say = opts.quiet ? () => {} : (s) => console.log(s);
  const server = createServer(serveStatic);
  let online = null;
  if (wantOnline) {
    try {
      const { attachOnline } = await import('./net/socket-server.js');
      online = await attachOnline(server, { ...(opts.onlineOpts || {}), log: opts.quiet ? undefined : (s) => console.log('[online] ' + s) });
    } catch (e) {
      say('Online rooms disabled (' + (e && e.code === 'ERR_MODULE_NOT_FOUND' ? 'run "npm install" to add socket.io' : e.message) + ').');
    }
  }
  await new Promise((r) => server.listen(port, host, r));
  const actualPort = server.address().port;
  const extras = [];
  if (existsSync(join(ROOT, 'tests.html'))) extras.push('tests: /tests.html');
  if (online && existsSync(join(ROOT, 'tools/online-dev.html'))) extras.push('online dev table: /tools/online-dev.html');
  say('STAKE NIGHTS DX running at http://localhost:' + actualPort + '/' + (extras.length ? '  (' + extras.join(', ') + ')' : '')
    + (online ? '' : '  [offline only]'));
  return {
    server, port: actualPort, online,
    close: async () => {
      // io.close() also closes the http server it is attached to.
      if (online) await online.close();
      else await new Promise((r) => server.close(() => r()));
    },
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) startServer();
