#!/usr/bin/env node
/**
 * Recupera o crea el acceso de ADMINISTRADOR directamente desde el servidor
 * local (sin contraseña de equipo ni interacción por teclado).
 * Requiere cargar `/etc/rondas-hhr.env` (`DATA_DIR`, `TEAM_ENC_KEY`,
 * `ACCOUNTS_SERVER_SECRET`, `TOTP_ENC_KEY` y `SYNC_TOKEN_SHA256`).
 * Ver docs/DESPLIEGUE_LOCAL.md y docs/OPERACION.md.
 *
 *   set -a && . /etc/rondas-hhr.env && set +a
 *   node scripts/recover-admin.mjs 31.234.565-K
 *   node scripts/recover-admin.mjs 31.234.565-K "Nombre Apellido"
 *
 * La cuenta queda como administradora activa con clave inicial igual al RUT
 * sin dígito verificador (vence en 12 h); al entrar pide crear una clave personal.
 */
import { resolve } from 'node:path';
import { importEncKey, b64ToBytes } from '../src/sync/crypto.js';
import { createAccounts } from '../src/sync/accounts.js';
import { credentialsFor, decryptProfile, encryptProfile } from '../src/sync/accountCrypto.js';
import { accountRut, initialPasswordForRut, INITIAL_PASSWORD_HOURS } from '../src/core/accounts.js';
import { createFsBlobStore } from './fs-blob-store.mjs';

const [rutArg, nombre] = process.argv.slice(2);
const dataDir = process.env.DATA_DIR;
const teamEncKey = (process.env.TEAM_ENC_KEY || '').trim();
if (!dataDir) {
  console.error('Falta DATA_DIR (directorio de datos del servidor local).');
  process.exit(1);
}
if (!teamEncKey || b64ToBytes(teamEncKey).length !== 32) {
  console.error('Falta TEAM_ENC_KEY válida en el entorno (carga /etc/rondas-hhr.env).');
  process.exit(1);
}
const rut = accountRut(rutArg);
if (!rut) {
  console.error('Indica un RUT válido, p. ej. 31.234.565-K');
  process.exit(1);
}

const teamKey = await importEncKey(teamEncKey);
const store = createFsBlobStore(resolve(dataDir), { namespace: process.env.BLOB_STORE_NAMESPACE || '' });

// Si ya hay cuentas creadas, valida que TEAM_ENC_KEY coincida con los datos existentes.
const { blobs } = await store.list({ prefix: '_cuentas/u/' });
if (blobs.length) {
  let ok = false;
  for (const b of blobs) {
    const u = /** @type {{id?: string, perfil?: {iv: string, ct: string}} | null} */ (await store.get(b.key, { type: 'json' }));
    if (
      u?.id &&
      u?.perfil &&
      (await decryptProfile(teamKey, u.id, u.perfil).then(
        () => true,
        () => false,
      ))
    ) {
      ok = true;
      break;
    }
  }
  if (!ok) {
    console.error('TEAM_ENC_KEY no coincide con las cuentas existentes en DATA_DIR.');
    process.exit(1);
  }
}

const accounts = createAccounts({
  store,
  secret: (process.env.ACCOUNTS_SERVER_SECRET || '').trim().toLowerCase(),
  teamSecret: (process.env.SYNC_TOKEN_SHA256 || '').trim().toLowerCase(),
  totpSecret: (process.env.TOTP_ENC_KEY || '').trim().toLowerCase(),
  require2fa: process.env.REQUIRE_2FA ?? 'off',
});
if (!accounts.ready) {
  console.error(accounts.configError);
  process.exit(1);
}

const tempPassword = initialPasswordForRut(rut);
const credentials = (/** @type {string} */ uid, /** @type {string} */ complemento) =>
  credentialsFor({ password: tempPassword, teamKeyB64: teamEncKey, uid, complemento });
const perfil = nombre ? (/** @type {string} */ uid) => encryptProfile(teamKey, uid, { nombre, rut, rol: 'medico' }) : undefined;

const active = await accounts.active();
let creada = false;
if (active) {
  const r = await accounts.recoverAdmin({ rut, credentials, perfil });
  creada = r.creada;
} else {
  if (!perfil) {
    console.error('Las cuentas aún no están activadas: indica el nombre entre comillas para crear el primer administrador.');
    process.exit(1);
  }
  await accounts.bootstrapAdmin({ rut, credentials, perfil });
  creada = true;
}

console.log(
  `${creada ? 'Cuenta creada' : 'Cuenta recuperada'}: ${rut} es administrador/a (2FA restablecido). Entra con tu RUT sin dígito verificador (${tempPassword}) y crea tu clave personal (vence en ${INITIAL_PASSWORD_HOURS} h).`,
);
