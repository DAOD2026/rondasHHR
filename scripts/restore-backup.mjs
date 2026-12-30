#!/usr/bin/env node
/**
 * Restaura un respaldo diario del servidor local del hospital (ver docs/DESPLIEGUE_LOCAL.md).
 *
 *   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/restore-backup.mjs --list
 *   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/restore-backup.mjs 2026-11-20 --dry-run
 *   … node scripts/restore-backup.mjs 2026-11-20 --cuentas   (repone también las cuentas que falten)
 *   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/restore-backup.mjs 2026-11-20
 *
 * No borra nada del servidor: vuelve a escribir las versiones del respaldo; si
 * ya hay una más nueva de un elemento, sigue ganando esa. Los datos siguen
 * cifrados (el script nunca ve contenido legible).
 */
import { resolve } from 'node:path';
import { listBackups, restoreBackup, restoreAttachments, restoreAuditLog } from '../src/sync/backup.js';
import { createFsBlobStore } from './fs-blob-store.mjs';

const dataDir = process.env.DATA_DIR;
const backupDir = process.env.BACKUP_DIR;
if (!dataDir || !backupDir) {
  console.error('Faltan DATA_DIR y BACKUP_DIR (directorios de datos y respaldos del servidor local).');
  process.exit(1);
}
const ns = process.env.BLOB_STORE_NAMESPACE || '';
const respaldos = createFsBlobStore(resolve(backupDir), { namespace: ns });
const sync = createFsBlobStore(resolve(dataDir), { namespace: ns });
const args = process.argv.slice(2);

if (!args.length || args.includes('--list')) {
  const days = await listBackups(respaldos);
  console.log(days.length ? `Respaldos disponibles:\n${days.join('\n')}` : 'No hay respaldos.');
} else {
  const day = args[0];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) {
    console.error('Indica el día como AAAA-MM-DD (o --list).');
    process.exit(1);
  }
  const dryRun = args.includes('--dry-run');
  const r = await restoreBackup({ source: respaldos, target: sync, day, dryRun, accounts: args.includes('--cuentas') });
  console.log(dryRun ? `Prueba: se restaurarían ${r.claves} versiones del ${day}.` : `Restauradas ${r.escritas} versiones del ${day}.`);
  // Contenido de adjuntos que falte en el servidor (respaldo incremental).
  const a = await restoreAttachments({ source: respaldos, target: sync, dryRun });
  console.log(
    dryRun
      ? `Prueba: se restaurarían ${a.partes} partes de adjuntos.`
      : `Restauradas ${a.escritas} partes de adjuntos. Recarga la app en los PC.`,
  );
  // Registro de accesos que falte (ADR 0014).
  const g = await restoreAuditLog({ source: respaldos, target: sync, dryRun });
  console.log(
    dryRun
      ? `Prueba: se restaurarían ${g.eventos} eventos del registro de accesos.`
      : `Restaurados ${g.escritos} eventos del registro de accesos.`,
  );
}
