/**
 * Ciclo de vida clínico (M-06 — Ley 20.584 / DS 41):
 *  - Cierre clínico inmutable (`cerrada_en`): tras cerrar, el registro queda en solo lectura.
 *  - Adendas fechadas y firmadas (`f.adenda_<id>`): solo se agregan; se sincronizan campo a campo sin sobrescribirse.
 *  - Conciliación con Eloísa (`eloisa_en`, `eloisa_folio`): trazabilidad del volcado a la ficha oficial.
 */
import { normalizeRecord } from './record.js';
import { isAttended } from './patient.js';
import { isVoidedRecord, isClosedRecord, ADDENDUM_PREFIX } from './fields.js';
import { fmtDateTime } from './format.js';

/** @typedef {import('../domain').Atencion} Atencion */
/** @typedef {{id: string, at: number, autor: string, autorId: string, texto: string}} AdendaClinica */

/**
 * Cierra clínicamente una atención atendida (inmutable; solo admite adendas posteriores).
 * @param {Atencion} rec
 * @param {{autor?: string, autorId?: string, at?: number}} [o]
 * @returns {Atencion}
 */
export function closeRecord(rec, { autor = '', autorId = '', at = Date.now() } = {}) {
  if (isVoidedRecord(rec)) throw new Error('No se puede cerrar una atención anulada.');
  if (isClosedRecord(rec)) throw new Error('La atención ya está cerrada.');
  if (!isAttended(rec)) throw new Error('No se puede cerrar un preingreso sin datos clínicos.');
  const r = normalizeRecord(rec);
  const stamp = Math.max(at, (r.updated || 0) + 1);
  r.ft = { ...(r.ft || {}) };
  r.f.cerrada_en = new Date(at).toISOString();
  r.ft['f.cerrada_en'] = stamp;
  if (autor) {
    r.f.cerrada_por = String(autor).trim();
    r.ft['f.cerrada_por'] = stamp;
  }
  if (autorId) {
    r.f.cerrada_por_id = String(autorId).trim();
    r.ft['f.cerrada_por_id'] = stamp;
  }
  r.updated = stamp;
  return normalizeRecord(r);
}

/**
 * Agrega una adenda clínica fechada y firmada (solo anexión; cada adenda tiene clave propia).
 * @param {Atencion} rec
 * @param {{texto: string, autor?: string, autorId?: string, at?: number, rand?: () => number}} o
 * @returns {Atencion}
 */
export function addAddendum(rec, { texto, autor = '', autorId = '', at = Date.now(), rand = Math.random }) {
  if (isVoidedRecord(rec)) throw new Error('No se puede agregar adenda a una atención anulada.');
  const clean = String(texto || '').trim();
  if (clean.length < 4) throw new Error('Escribe el texto de la adenda (al menos 4 caracteres).');
  const r = normalizeRecord(rec);
  const stamp = Math.max(at, (r.updated || 0) + 1);
  const suffix = rand().toString(36).slice(2, 6).padEnd(4, '0');
  const key = `${ADDENDUM_PREFIX}${at.toString(36)}_${suffix}`;
  r.ft = { ...(r.ft || {}) };
  r.f[key] = JSON.stringify({
    at,
    autor: String(autor || '').trim(),
    autorId: String(autorId || '').trim(),
    texto: clean,
  });
  r.ft['f.' + key] = stamp;
  r.updated = stamp;
  return normalizeRecord(r);
}

/**
 * Parsea el contenido JSON de una adenda; null si está vacío o dañado.
 * @param {string} id
 * @param {string | undefined} raw
 * @returns {AdendaClinica | null}
 */
function parseAddendum(id, raw) {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw);
    const texto = typeof p?.texto === 'string' ? p.texto.trim() : '';
    if (!texto) return null;
    return {
      id,
      at: Number.isFinite(p.at) ? Number(p.at) : 0,
      autor: typeof p.autor === 'string' ? p.autor.trim() : '',
      autorId: typeof p.autorId === 'string' ? p.autorId.trim() : '',
      texto,
    };
  } catch {
    return null;
  }
}

/**
 * Lista cronológica de las adendas clínicas de una atención.
 * @param {{f?: Record<string, string | undefined>} | null | undefined} rec
 * @returns {AdendaClinica[]}
 */
export function recordAddenda(rec) {
  /** @type {AdendaClinica[]} */
  const list = [];
  for (const [k, v] of Object.entries(rec?.f || {})) {
    if (!k.startsWith(ADDENDUM_PREFIX)) continue;
    const item = parseAddendum(k, v);
    if (item) list.push(item);
  }
  return list.sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : 1));
}

/**
 * Líneas legibles de adendas para Nota para Eloísa y PDF.
 * @param {{f?: Record<string, string | undefined>} | null | undefined} rec
 * @returns {string[]}
 */
export function formatAddendaLines(rec) {
  return recordAddenda(rec).map((a) => {
    const when = a.at ? fmtDateTime(new Date(a.at)) : 'Sin fecha';
    const who = a.autor ? ` · ${a.autor}` : '';
    return `[${when}${who}] ${a.texto}`;
  });
}

/** Asigna un campo de texto y su timestamp en `r.ft` si `value` no está vacío. @param {Atencion} r @param {string} key @param {string} value @param {number} stamp */
function setStamped(r, key, value, stamp) {
  const clean = String(value || '').trim();
  if (!clean) return;
  r.f[key] = clean;
  r.ft = { ...(r.ft || {}), ['f.' + key]: stamp };
}

/**
 * Marca una atención clínica como volcada y conciliada en la ficha oficial Eloísa.
 * Si ya estaba marcada, conserva o actualiza el folio sin sobrescribir datos clínicos.
 * @param {Atencion} rec
 * @param {{folio?: string, autor?: string, autorId?: string, at?: number}} [o]
 * @returns {Atencion}
 */
export function markEloisa(rec, { folio = '', autor = '', autorId = '', at = Date.now() } = {}) {
  if (isVoidedRecord(rec)) throw new Error('No se puede conciliar una atención anulada.');
  if (!isAttended(rec)) throw new Error('Solo se concilian atenciones con datos clínicos.');
  const r = normalizeRecord(rec);
  const stamp = Math.max(at, (r.updated || 0) + 1);
  if (!r.f.eloisa_en) setStamped(r, 'eloisa_en', new Date(at).toISOString(), stamp);
  setStamped(r, 'eloisa_por', autor, stamp);
  setStamped(r, 'eloisa_por_id', autorId, stamp);
  setStamped(r, 'eloisa_folio', folio, stamp);
  r.updated = stamp;
  return normalizeRecord(r);
}
