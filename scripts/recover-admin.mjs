#!/usr/bin/env node
/**
 * Recupera el acceso de ADMINISTRADOR cuando nadie puede entrar como
 * administrador (claves olvidadas). Requiere la contraseña del equipo, los
 * secretos del servidor y el almacén (disco local `DATA_DIR` o Netlify).
 * Ver docs/OPERACION.md y docs/DESPLIEGUE_LOCAL.md.
 *
 * Servidor local del hospital:
 *   DATA_DIR=/var/lib/hhr-rondas ACCOUNTS_SERVER_SECRET=… TOTP_ENC_KEY=… node scripts/recover-admin.mjs 31.234.565-K
 *
 * Netlify:
 *   NETLIFY_SITE_ID=… NETLIFY_AUTH_TOKEN=… ACCOUNTS_SERVER_SECRET=… TOTP_ENC_KEY=… node scripts/recover-admin.mjs 31.234.565-K
 *   … node scripts/recover-admin.mjs 31.234.565-K "Nombre Apellido"
 *
 * La cuenta de ese RUT (o una nueva, si se indica el nombre) queda como
 * administradora activa con una clave temporal aleatoria (vence en 12 h); al
 * entrar pide crear una clave nueva. La contraseña del equipo se pide por
 * teclado (no queda en el historial de la terminal) y nunca sale del PC.
 */
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { deriveTeamKeys, tokenHash, importEncKey, passphraseProblem } from '../src/sync/crypto.js';
import { createAccounts } from '../src/sync/accounts.js';
import { credentialsFor, decryptProfile, encryptProfile } from '../src/sync/accountCrypto.js';
import { accountRut, generateTempPassword, INITIAL_PASSWORD_HOURS } from '../src/core/accounts.js';
import { createFsBlobStore } from './fs-blob-store.mjs';

const [rutArg, nombre] = process.argv.slice(2);
const useLocal = Boolean(process.env.DATA_DIR);
const siteID = process.env.NETLIFY_SITE_ID;
const token = process.env.NETLIFY_AUTH_TOKEN;
if (!useLocal && (!siteID || !token)) {
  console.error('Indica DATA_DIR (servidor local) o NETLIFY_SITE_ID y NETLIFY_AUTH_TOKEN (Netlify).');
  process.exit(1);
}
const rut = accountRut(rutArg);
if (!rut) {
  console.error('Indica un RUT válido, p. ej. 31.234.565-K');
  process.exit(1);
}
const rl = createInterface({ input: process.stdin, output: process.stdout });
const pass = (await rl.question('Contraseña del equipo (XXXXX-XXXXX-XXXXX-XXXXX): ')).trim();
rl.close();
if (passphraseProblem(pass)) {
  console.error('Formato de contraseña del equipo inválido.');
  process.exit(1);
}
const keys = await deriveTeamKeys(pass);
const teamKey = await importEncKey(keys.encKey);
const store = useLocal
  ? createFsBlobStore(resolve(/** @type {string} */ (process.env.DATA_DIR)), { namespace: process.env.BLOB_STORE_NAMESPACE || '' })
  : (await import('@netlify/blobs')).getStore({ name: 'hhr-rondas', siteID, token, consistency: 'strong' });

// La contraseña debe ser la del equipo: debe abrir el perfil de alguna cuenta existente.
const { blobs } = await store.list({ prefix: '_cuentas/u/' });
let ok = false;
for (const b of blobs) {
  const u = await store.get(b.key, { type: 'json' });
  if (
    await decryptProfile(teamKey, u.id, u.perfil).then(
      () => true,
      () => false,
    )
  ) {
    ok = true;
    break;
  }
}
if (!ok) {
  console.error('Esa contraseña no abre los datos de las cuentas: no es la contraseña del equipo.');
  process.exit(1);
}

const teamSecret = tokenHash(keys.token);
const serverSecret = (process.env.ACCOUNTS_SERVER_SECRET || '').trim().toLowerCase();
const totpSecret = (process.env.TOTP_ENC_KEY || '').trim().toLowerCase();
const accounts = createAccounts({
  store,
  secret: serverSecret,
  teamSecret,
  totpSecret,
});
if (!accounts.ready) {
  console.error(accounts.configError);
  process.exit(1);
}
const tempPassword = generateTempPassword();
const r = await accounts.recoverAdmin({
  rut,
  credentials: (uid, complemento) => credentialsFor({ password: tempPassword, teamKeyB64: keys.encKey, uid, complemento }),
  perfil: nombre ? (uid) => encryptProfile(teamKey, uid, { nombre, rut, rol: 'medico' }) : undefined,
});
console.log(
  `${r.creada ? 'Cuenta creada' : 'Cuenta recuperada'}: ${rut} es administrador/a (2FA restablecido). Entra con la clave temporal ${tempPassword}, crea tu clave personal y activa Google Authenticator (vence en ${INITIAL_PASSWORD_HOURS} h).`,
);
