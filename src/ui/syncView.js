/**
 * Indicador mínimo de sincronización en el encabezado (`#syncBadge`).
 * La sincronización corre automáticamente con la sesión del servidor local;
 * hacer clic en la insignia fuerza una sincronización inmediata.
 */
import { fmtDateTime } from '../core/format.js';
import { STATUS_LABELS } from './syncController.js';
import { $, toast, required, errorToast } from './dom.js';
import { backupText } from '../core/serverBackup.js';

/** @param {import('./context.js').AppContext} ctx */
const syncOf = (ctx) => required(ctx.sync, 'ctx.sync (main.js lo asigna antes de iniciar la vista)');

/** @param {import('./context.js').AppContext} ctx */
export function initSyncView(ctx) {
  $('#syncBadge').addEventListener('click', async () => {
    const r = await syncOf(ctx).syncNow();
    if (!r) return;
    if ('error' in r) return errorToast(r.error);
    toast(
      r.got ? `Sincronizado: ${r.got} ${r.got === 1 ? 'cambio recibido' : 'cambios recibidos'} de otros equipos` : 'Sincronizado',
      r.got ? 3500 : 1800,
    );
  });
}

/** Actualiza la insignia del encabezado con el estado actual de sincronización. @param {import('./context.js').AppContext} ctx */
export function renderSyncView(ctx) {
  const s = ctx.sync?.state;
  if (!s) return;
  const label = STATUS_LABELS[s.status];
  const badge = $('#syncBadge');
  badge.hidden = !s.configured || !s.available;
  badge.className = 'syncBadge ' + s.status;
  badge.textContent = s.status === 'idle' ? 'Sincronizado' : label;
  badge.title =
    s.message ||
    (s.lastSync ? 'Última sincronización: ' + fmtDateTime(new Date(s.lastSync)) : 'Sincronización automática') + backupText(s.lastBackupAt);
}
