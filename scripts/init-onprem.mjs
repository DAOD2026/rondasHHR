#!/usr/bin/env node
/**
 * Asistente único de instalación para el servidor local del hospital.
 *
 * En un solo paso (sin contraseña de equipo en el navegador ni en papel):
 *  1. Crea los directorios `DATA_DIR` y `BACKUP_DIR` (validando que sean distintos).
 *  2. Genera la llave de cifrado en reposo (`TEAM_ENC_KEY`) y los secretos
 *     dedicados del servidor (`ACCOUNTS_SERVER_SECRET`, `TOTP_ENC_KEY`, `SYNC_TOKEN_SHA256`).
 *  3. Verifica el almacenamiento en disco (`verifyBlobStoreConformance`).
 *  4. Escribe el archivo `.env` con permisos `0640` (sin sobrescribir salvo `--force`).
 *  5. Si se indica `--admin-rut` y `--admin-nombre`, crea el primer administrador
 *     (clave inicial = RUT sin dígito verificador) y activa las cuentas de inmediato.
 *
 * Uso:
 *   node scripts/init-onprem.mjs \
 *     --env /etc/rondas-hhr.env \
 *     --data-dir /var/lib/hhr-rondas \
 *     --backup-dir /var/backups/hhr-rondas \
 *     --admin-rut 31.234.565-K \
 *     --admin-nombre "Nombre Apellido" \
 *     --require-2fa off
 */
import { mkdir, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { importEncKey } from '../src/sync/crypto.js';
import { verifyBlobStoreConformance } from '../src/sync/blobStore.js';
import { createAccounts } from '../src/sync/accounts.js';
import { credentialsFor, encryptProfile } from '../src/sync/accountCrypto.js';
import { accountRut, initialPasswordForRut, INITIAL_PASSWORD_HOURS } from '../src/core/accounts.js';
import { createFsBlobStore } from './fs-blob-store.mjs';

/**
 * Crea el primer administrador en `store` usando `teamEncKey` y activa las cuentas.
 * @param {{
 *   store: import('../src/sync/server.js').BlobStore,
 *   teamEncKey: string,
 *   syncTokenSha256: string,
 *   accountsServerSecret: string,
 *   totpEncKey: string,
 *   require2fa: 'off' | 'admin' | 'all',
 *   adminRut: string,
 *   adminNombre: string,
 *   adminRol: string,
 * }} o
 */
async function createInitialAdmin(o) {
  const rut = accountRut(o.adminRut);
  if (!rut) throw new Error('RUT de administrador inválido.');
  const nombre = (o.adminNombre || '').trim();
  if (!nombre) throw new Error('Indica el nombre completo del primer administrador.');
  const accounts = createAccounts({
    store: o.store,
    secret: o.accountsServerSecret,
    teamSecret: o.syncTokenSha256,
    totpSecret: o.totpEncKey,
    require2fa: o.require2fa,
  });
  const teamKey = await importEncKey(o.teamEncKey);
  const claveInicial = initialPasswordForRut(rut);
  const r = await accounts.bootstrapAdmin({
    rut,
    rol: o.adminRol,
    credentials: (uid, complemento) => credentialsFor({ password: claveInicial, teamKeyB64: o.teamEncKey, uid, complemento }),
    perfil: (uid) => encryptProfile(teamKey, uid, { nombre, rut, rol: o.adminRol }),
  });
  return { uid: r.uid, rut: r.rut, nombre, rol: o.adminRol, claveInicial };
}

/** Construye el contenido del archivo `.env`. @param {Record<string, string | number>} v */
const formatEnvFile = (v) =>
  ['# Configuración del servidor local · Rondas HHR', ...Object.entries(v).map(([k, val]) => `${k}=${val}`), ''].join('\n');

/**
 * @typedef {{
 *   envPath: string,
 *   dataDir: string,
 *   backupDir: string,
 *   host?: string,
 *   port?: number,
 *   require2fa?: 'off' | 'admin' | 'all',
 *   adminRut?: string,
 *   adminNombre?: string,
 *   adminRol?: string,
 *   force?: boolean,
 * }} InitOnPremOptions
 */

/** Normaliza opciones con valores por defecto. @param {InitOnPremOptions} o */
const normalizeInitOpts = (o) => ({
  host: o.host || '127.0.0.1',
  port: o.port || 8080,
  require2fa: o.require2fa || /** @type {'off' | 'admin' | 'all'} */ ('off'),
  adminRut: o.adminRut || '',
  adminNombre: o.adminNombre || '',
  adminRol: o.adminRol || 'medico',
  force: Boolean(o.force),
});

/**
 * Inicializa un despliegue local completo y devuelve la configuración generada.
 * @param {InitOnPremOptions} o
 */
export async function initOnPrem(o) {
  const cfg = normalizeInitOpts(o);
  const absEnv = resolve(o.envPath);
  const absData = resolve(o.dataDir);
  const absBackup = resolve(o.backupDir);
  if (absData === absBackup) throw new Error('BACKUP_DIR debe ser un directorio distinto de DATA_DIR.');
  if (existsSync(absEnv) && !cfg.force) {
    throw new Error(`El archivo ${absEnv} ya existe. Usa --force si realmente quieres sobrescribirlo.`);
  }
  await Promise.all([
    mkdir(absData, { recursive: true }),
    mkdir(absBackup, { recursive: true }),
    mkdir(dirname(absEnv), { recursive: true }),
  ]);

  const teamEncKey = randomBytes(32).toString('base64');
  const syncTokenSha256 = randomBytes(32).toString('hex');
  const accountsServerSecret = randomBytes(32).toString('hex');
  const totpEncKey = randomBytes(32).toString('hex');

  const store = createFsBlobStore(absData);
  const storeCheck = await verifyBlobStoreConformance(store);
  if (!storeCheck.ok) throw new Error(`Falló la verificación de almacenamiento: ${storeCheck.errors.join('; ')}`);

  const admin = cfg.adminRut
    ? await createInitialAdmin({
        store,
        teamEncKey,
        syncTokenSha256,
        accountsServerSecret,
        totpEncKey,
        require2fa: cfg.require2fa,
        adminRut: cfg.adminRut,
        adminNombre: cfg.adminNombre,
        adminRol: cfg.adminRol,
      })
    : null;

  const content = formatEnvFile({
    HOST: cfg.host,
    PORT: cfg.port,
    DATA_DIR: absData,
    BACKUP_DIR: absBackup,
    TEAM_ENC_KEY: teamEncKey,
    SYNC_TOKEN_SHA256: syncTokenSha256,
    ACCOUNTS_SERVER_SECRET: accountsServerSecret,
    TOTP_ENC_KEY: totpEncKey,
    REQUIRE_2FA: cfg.require2fa,
  });
  await writeFile(absEnv, content, { mode: 0o640 });
  await chmod(absEnv, 0o640).catch(() => {});

  return {
    ok: true,
    envPath: absEnv,
    dataDir: absData,
    backupDir: absBackup,
    teamEncKey,
    syncTokenSha256,
    accountsServerSecret,
    totpEncKey,
    require2fa: cfg.require2fa,
    storeCheck,
    admin,
  };
}

/** Lee una bandera `--nombre valor` de argv. @param {string[]} args @param {string} flag @param {string} fallback */
function argOf(args, flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

/** Pide datos faltantes del primer administrador si la terminal es interactiva. @param {string} rut @param {string} nombre */
async function resolveAdminArgs(rut, nombre) {
  if ((rut && nombre) || !process.stdin.isTTY) return { adminRut: rut, adminNombre: nombre };
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const adminRut = rut || (await rl.question('RUT del primer administrador (ej. 31.234.565-K): ')).trim();
    const adminNombre = nombre || (await rl.question('Nombre completo del primer administrador: ')).trim();
    return { adminRut, adminNombre };
  } finally {
    rl.close();
  }
}

async function main() {
  const args = process.argv.slice(2);
  const r2faRaw = argOf(args, '--require-2fa', 'off');
  const require2fa = r2faRaw === 'admin' || r2faRaw === 'all' ? r2faRaw : 'off';
  const { adminRut, adminNombre } = await resolveAdminArgs(argOf(args, '--admin-rut', ''), argOf(args, '--admin-nombre', ''));
  if (!adminRut || !adminNombre) {
    console.error('Indica --admin-rut <RUT> y --admin-nombre "<Nombre completo>" para crear el primer administrador.');
    process.exit(1);
  }
  const res = await initOnPrem({
    envPath: argOf(args, '--env', './rondas-hhr.env'),
    dataDir: argOf(args, '--data-dir', './data-hhr'),
    backupDir: argOf(args, '--backup-dir', './backups-hhr'),
    host: argOf(args, '--host', '127.0.0.1'),
    port: Number(argOf(args, '--port', '8080')),
    require2fa,
    adminRut,
    adminNombre,
    adminRol: argOf(args, '--admin-rol', 'medico'),
    force: args.includes('--force'),
  });
  console.log('Instalación local lista:');
  console.log(`  Archivo .env : ${res.envPath} (permisos 640)`);
  console.log(`  Datos        : ${res.dataDir} (verificación OK)`);
  console.log(`  Respaldos    : ${res.backupDir}`);
  console.log(`  Política 2FA : ${res.require2fa}`);
  if (res.admin) {
    console.log(`  Administrador: ${res.admin.rut} (${res.admin.nombre})`);
    console.log(`  Clave inicial: ${res.admin.claveInicial} (RUT sin dígito verificador; vence en ${INITIAL_PASSWORD_HOURS} h)`);
  }
  console.log('');
  console.log('Siguiente paso:');
  console.log(`  set -a && . "${res.envPath}" && set +a && node scripts/server-onprem.mjs`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
