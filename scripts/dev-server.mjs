#!/usr/bin/env node
/**
 * Servidor local de desarrollo y pruebas E2E (guarda en memoria, se pierde al cerrar).
 *
 * Uso:
 *   npm run build
 *   SYNC_TOKEN_SHA256=<64_hex> ACCOUNTS_SERVER_SECRET=<64_hex> TOTP_ENC_KEY=<64_hex> npm run dev
 *   -> http://localhost:8787  y  http://127.0.0.1:8787 (dos orígenes = dos "PC" distintos)
 */
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname, dirname, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createSyncHandler, memoryBlobStore } from '../src/sync/server.js';
import { createAccounts } from '../src/sync/accounts.js';
import { importEncKey } from '../src/sync/crypto.js';
import { credentialsFor, encryptProfile } from '../src/sync/accountCrypto.js';
import { accountRut, initialPasswordForRut } from '../src/core/accounts.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const port = Number(process.env.PORT || 8787);
const secret = (process.env.SYNC_TOKEN_SHA256 || '').toLowerCase();
const accountsSecret = (process.env.ACCOUNTS_SERVER_SECRET || '').toLowerCase();
const totpSecret = (process.env.TOTP_ENC_KEY || '').toLowerCase();
const TEST_TEAM_KEY = Buffer.alloc(32, 9).toString('base64');

/** Sincronización y cuentas sobre el mismo almacén en memoria. @param {{require2fa?: 'off' | 'admin' | 'all', firstRun?: boolean}} [o] */
const makeHandlers = ({
  require2fa = /** @type {'off' | 'admin' | 'all'} */ (process.env.REQUIRE_2FA || 'all'),
  firstRun = false,
} = {}) => {
  const store = memoryBlobStore();
  const accounts = createAccounts({
    store,
    secret: accountsSecret,
    teamSecret: secret,
    totpSecret,
    teamEncKey: firstRun ? TEST_TEAM_KEY : '',
    require2fa,
  });
  return {
    store,
    accounts,
    sync: createSyncHandler({ store, tokenHash: secret, accounts }),
    accountsHandler: accounts.handler,
  };
};
let handlers = makeHandlers();
/** RUT ya inicializados en la prueba actual (evita invalidar sesiones de otros PC al volver a entrar). */
let bootstrappedRuts = new Set();
/** Solo para las pruebas en navegador: cada prueba empieza con el servidor vacío. */
const TEST_RESET = process.env.E2E_RESET === '1';
/** @type {Readonly<Record<string, string>>} */
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json',
};

/** @typedef {import('node:http').IncomingMessage} Req @typedef {import('node:http').ServerResponse} Res */

/** Manejador de la API para una ruta, o null si no es de la API. @param {string} pathname */
function apiFor(pathname) {
  if (pathname.startsWith('/api/sync/')) return handlers.sync;
  if (pathname.startsWith('/api/cuentas/')) return handlers.accountsHandler;
  return null;
}

/**
 * Convierte la solicitud de Node en una `Request` estándar.
 * @param {Req} req @param {URL} url
 */
async function toRequest(req, url) {
  const method = req.method || 'GET';
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v !== undefined) headers.set(k, Array.isArray(v) ? v.join(', ') : v);
  }
  /** @type {Buffer[]} */
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = ['GET', 'HEAD'].includes(method) ? undefined : Buffer.concat(chunks);
  return new Request(url, { method, headers, body });
}

/** @param {Res} res @param {Response} r */
async function sendResponse(res, r) {
  res.writeHead(r.status, Object.fromEntries(r.headers));
  res.end(Buffer.from(await r.arrayBuffer()));
}

/** Sirve un archivo de dist/ (403 si la ruta sale de dist/). @param {Res} res @param {string} pathname */
async function serveFile(res, pathname) {
  const path = normalize(resolve(root, '.' + (pathname === '/' ? '/index.html' : decodeURIComponent(pathname))));
  if (!path.startsWith(root + sep)) {
    res.writeHead(403);
    res.end();
    return;
  }
  const data = await readFile(path);
  res.writeHead(200, { 'content-type': TYPES[extname(path)] || 'application/octet-stream' });
  res.end(data);
}

/**
 * Crea o recupera una cuenta administradora de prueba (solo con E2E_RESET=1),
 * replicando exactamente el bootstrap local de `scripts/init-onprem.mjs`.
 * @param {Req} req @param {Res} res @param {URL} url
 */
async function handleTestBootstrap(req, res, url) {
  const r = await toRequest(req, url);
  const b = /** @type {{rut?: string, nombre?: string, rol?: string, require2fa?: 'off' | 'admin' | 'all', reset?: boolean}} */ (
    await r.json().catch(() => ({}))
  );
  if (b.reset || (b.require2fa && !(await handlers.accounts.active()))) {
    handlers = makeHandlers({ require2fa: b.require2fa || 'off' });
    bootstrappedRuts = new Set();
  }
  const rut = accountRut(b.rut || '31.234.565-K');
  const nombre = (b.nombre || 'Dra. Admin Prueba').trim();
  const rol = b.rol || 'medico';
  const claveInicial = initialPasswordForRut(rut);
  if (bootstrappedRuts.has(rut)) {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ rut, nombre, claveInicial, alreadyExists: true }));
    return;
  }
  const teamKey = await importEncKey(TEST_TEAM_KEY);
  const credentials = (/** @type {string} */ uid, /** @type {string} */ complemento) =>
    credentialsFor({ password: claveInicial, teamKeyB64: TEST_TEAM_KEY, uid, complemento });
  const perfil = (/** @type {string} */ uid) => encryptProfile(teamKey, uid, { nombre, rut, rol });
  if (await handlers.accounts.active()) {
    await handlers.accounts.recoverAdmin({ rut, rol, credentials, perfil });
  } else {
    await handlers.accounts.bootstrapAdmin({ rut, rol, credentials, perfil });
  }
  bootstrappedRuts.add(rut);
  res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ rut, nombre, claveInicial, alreadyExists: false }));
}

/** @param {Req} req @param {Res} res */
async function route(req, res) {
  const url = new URL(req.url || '/', `http://${req.headers.host}`);
  if (TEST_RESET && req.method === 'POST' && url.pathname === '/__test__/reset') {
    const r = await toRequest(req, url);
    const b = /** @type {{firstRun?: boolean, require2fa?: 'off' | 'admin' | 'all'}} */ (await r.json().catch(() => ({})));
    handlers = makeHandlers({ firstRun: Boolean(b.firstRun), ...(b.require2fa ? { require2fa: b.require2fa } : {}) });
    bootstrappedRuts = new Set();
    res.writeHead(204);
    res.end();
    return;
  }
  if (TEST_RESET && req.method === 'POST' && url.pathname === '/__test__/bootstrap') {
    await handleTestBootstrap(req, res, url);
    return;
  }
  const api = apiFor(url.pathname);
  if (api) await sendResponse(res, await api(await toRequest(req, url)));
  else await serveFile(res, url.pathname);
}

createServer(async (req, res) => {
  try {
    await route(req, res);
  } catch {
    res.writeHead(404);
    res.end('No encontrado');
  }
}).listen(port, () => {
  console.log(`App en http://localhost:${port} y http://127.0.0.1:${port}`);
  if (!process.env.SYNC_TOKEN_SHA256) console.log('Aviso: sin SYNC_TOKEN_SHA256 la sincronización responde 503 (no configurada).');
});
