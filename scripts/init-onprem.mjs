#!/usr/bin/env node
/**
 * Asistente único de instalación para el servidor local del hospital.
 *
 * En un solo paso:
 *  1. Crea los directorios `DATA_DIR` y `BACKUP_DIR` (validando que sean distintos).
 *  2. Genera la contraseña del equipo (100 bits) y su huella `SYNC_TOKEN_SHA256`.
 *  3. Genera los secretos dedicados `ACCOUNTS_SERVER_SECRET` y `TOTP_ENC_KEY` (64 hex).
 *  4. Escribe el archivo `.env` con permisos `0640` (sin sobrescribir salvo `--force`).
 *  5. Verifica el almacenamiento en disco (`verifyBlobStoreConformance`).
 *
 * Uso:
 *   node scripts/init-onprem.mjs \
 *     --env /etc/rondas-hhr.env \
 *     --data-dir /var/lib/hhr-rondas \
 *     --backup-dir /var/backups/hhr-rondas \
 *     --require-2fa off
 */
import { mkdir, writeFile, chmod } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { generatePassphrase, deriveTeamKeys, tokenHash } from '../src/sync/crypto.js';
import { verifyBlobStoreConformance } from '../src/sync/blobStore.js';
import { createFsBlobStore } from './fs-blob-store.mjs';

/**
 * Inicializa un despliegue local completo y devuelve la configuración generada.
 * @param {{
 *   envPath: string,
 *   dataDir: string,
 *   backupDir: string,
 *   host?: string,
 *   port?: number,
 *   require2fa?: 'off' | 'admin' | 'all',
 *   force?: boolean,
 * }} o
 */
export async function initOnPrem({ envPath, dataDir, backupDir, host = '127.0.0.1', port = 8080, require2fa = 'off', force = false }) {
  const absEnv = resolve(envPath);
  const absData = resolve(dataDir);
  const absBackup = resolve(backupDir);
  if (absData === absBackup) throw new Error('BACKUP_DIR debe ser un directorio distinto de DATA_DIR.');
  if (existsSync(absEnv) && !force) {
    throw new Error(`El archivo ${absEnv} ya existe. Usa --force si realmente quieres sobrescribirlo.`);
  }
  await mkdir(absData, { recursive: true });
  await mkdir(absBackup, { recursive: true });
  await mkdir(dirname(absEnv), { recursive: true });

  const passphrase = generatePassphrase();
  const { token } = await deriveTeamKeys(passphrase);
  const syncTokenSha256 = tokenHash(token);
  const accountsServerSecret = randomBytes(32).toString('hex');
  const totpEncKey = randomBytes(32).toString('hex');

  const storeCheck = await verifyBlobStoreConformance(createFsBlobStore(absData));
  if (!storeCheck.ok) throw new Error(`Falló la verificación de almacenamiento: ${storeCheck.errors.join('; ')}`);

  const content = [
    '# Configuración del servidor local · Rondas HHR',
    `HOST=${host}`,
    `PORT=${port}`,
    `DATA_DIR=${absData}`,
    `BACKUP_DIR=${absBackup}`,
    `SYNC_TOKEN_SHA256=${syncTokenSha256}`,
    `ACCOUNTS_SERVER_SECRET=${accountsServerSecret}`,
    `TOTP_ENC_KEY=${totpEncKey}`,
    `REQUIRE_2FA=${require2fa}`,
    '',
  ].join('\n');
  await writeFile(absEnv, content, { mode: 0o640 });
  await chmod(absEnv, 0o640).catch(() => {});

  return {
    ok: true,
    envPath: absEnv,
    dataDir: absData,
    backupDir: absBackup,
    passphrase,
    syncTokenSha256,
    accountsServerSecret,
    totpEncKey,
    require2fa,
    storeCheck,
  };
}

/** Lee una bandera `--nombre valor` de argv. @param {string[]} args @param {string} flag @param {string} fallback */
function argOf(args, flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}

async function main() {
  const args = process.argv.slice(2);
  const r2faRaw = argOf(args, '--require-2fa', 'off');
  const require2fa = r2faRaw === 'admin' || r2faRaw === 'all' ? r2faRaw : 'off';
  const res = await initOnPrem({
    envPath: argOf(args, '--env', './rondas-hhr.env'),
    dataDir: argOf(args, '--data-dir', './data-hhr'),
    backupDir: argOf(args, '--backup-dir', './backups-hhr'),
    host: argOf(args, '--host', '127.0.0.1'),
    port: Number(argOf(args, '--port', '8080')),
    require2fa,
    force: args.includes('--force'),
  });
  console.log('Instalación local lista:');
  console.log(`  Archivo .env : ${res.envPath} (permisos 640)`);
  console.log(`  Datos        : ${res.dataDir} (verificación OK)`);
  console.log(`  Respaldos    : ${res.backupDir}`);
  console.log(`  Política 2FA : ${res.require2fa}`);
  console.log('');
  console.log('IMPORTANTE — Contraseña del equipo (guárdala en lugar seguro, NO queda en el .env):');
  console.log(`  ${res.passphrase}`);
  console.log('');
  console.log('Siguiente paso:');
  console.log(`  set -a && . "${res.envPath}" && set +a && node scripts/server-onprem.mjs`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
