#!/usr/bin/env node
/**
 * Restaura un respaldo diario del servidor (ver docs/OPERACION.md y docs/DESPLIEGUE_LOCAL.md).
 *
 * Servidor local del hospital (disco):
 *   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/restore-backup.mjs --list
 *   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/restore-backup.mjs 2026-11-20 --dry-run
 *   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/restore-backup.mjs 2026-11-20
 *
 * Netlify:
 *   NETLIFY_SITE_ID=… NETLIFY_AUTH_TOKEN=… node scripts/restore-backup.mjs --list
 *   NETLIFY_SITE_ID=… NETLIFY_AUTH_TOKEN=… node scripts/restore-backup.mjs 2026-11-20 --dry-run
 *   … node scripts/restore-backup.mjs 2026-11-20 --cuentas   (repone también las cuentas que falten)
 *   NETLIFY_SITE_ID=… NETLIFY_AUTH_TOKEN=… node scripts/restore-backup.mjs 2026-11-20
 *
 * No borra nada del servidor: vuelve a escribir las versiones del respaldo; si
 * ya hay una más nueva de un elemento, sigue ganando esa. Los datos siguen
 * cifrados (el script nunca ve contenido legible).
 */
import { resolve } from 'node:path';
import { listBackups, restoreBackup, restoreAttachments, restoreAuditLog } from '../src/sync/backup.js';
import { createFsBlobStore } from './fs-blob-store.mjs';

/** Abre los almacenes de respaldos y de sincronización (disco local o Netlify). */
async function openStores() {
  if (process.env.DATA_DIR && process.env.BACKUP_DIR) {
    const ns = process.env.BLOB_STORE_NAMESPACE || '';
    return {
      respaldos: createFsBlobStore(resolve(process.env.BACKUP_DIR), { namespace: ns }),
      sync: createFsBlobStore(resolve(process.env.DATA_DIR), { namespace: ns }),
    };
  }
  const siteID = process.env.NETLIFY_SITE_ID;
  const token = process.env.NETLIFY_AUTH_TOKEN;
  if (!siteID || !token) {
    console.error('Indica DATA_DIR y BACKUP_DIR (servidor local) o NETLIFY_SITE_ID y NETLIFY_AUTH_TOKEN (Netlify).');
    process.exit(1);
  }
  const { getStore } = await import('@netlify/blobs');
  return {
    respaldos: getStore({ name: 'hhr-rondas-respaldos', siteID, token }),
    sync: getStore({ name: 'hhr-rondas', siteID, token, consistency: 'strong' }),
  };
}

const { respaldos, sync } = await openStores();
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
