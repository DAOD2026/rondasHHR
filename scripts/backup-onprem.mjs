#!/usr/bin/env node
/**
 * Respaldo diario para servidor local del hospital (cron / systemd timer).
 *
 * Copia los bloques cifrados (atenciones, fichas, cuentas), adjuntos y bitácora
 * de accesos desde `DATA_DIR` hacia `BACKUP_DIR` (idealmente otro disco o NAS).
 * Nunca descifra ni lee datos personales.
 *
 * Uso:
 *   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/backup-onprem.mjs
 */
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { dailyBackup, backupAttachments, backupAuditLog } from '../src/sync/backup.js';
import { createFsBlobStore } from './fs-blob-store.mjs';

/**
 * Ejecuta el respaldo completo de disco local a disco de respaldos.
 * @param {{dataDir: string, backupDir: string, namespace?: string, now?: number}} o
 */
export async function runOnPremBackup({ dataDir, backupDir, namespace = '', now = Date.now() }) {
  const srcDir = resolve(dataDir);
  const dstDir = resolve(backupDir);
  if (srcDir === dstDir) throw new Error('BACKUP_DIR debe ser un directorio distinto de DATA_DIR.');
  const source = createFsBlobStore(srcDir, { namespace });
  const target = createFsBlobStore(dstDir, { namespace });
  const started = Date.now();
  const datos = await dailyBackup({ source, target, now });
  const adjuntos = await backupAttachments({ source, target });
  const auditoria = await backupAuditLog({ source, target });
  return { ok: true, datos, adjuntos, auditoria, ms: Date.now() - started };
}

async function main() {
  const dataDir = process.env.DATA_DIR;
  const backupDir = process.env.BACKUP_DIR;
  if (!dataDir || !backupDir) {
    console.error('Faltan DATA_DIR y BACKUP_DIR (directorios distintos).');
    process.exit(1);
  }
  const res = await runOnPremBackup({ dataDir, backupDir, namespace: process.env.BLOB_STORE_NAMESPACE || '' });
  console.log(JSON.stringify({ fn: 'backup-onprem', ...res }));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
