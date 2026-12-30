/**
 * Llave de este PC (`D`) y sus estuches (ADR 0016).
 *
 * `D` nunca se guarda legible. En localStorage (`llave_pc`) queda envuelta:
 *  - una vez por cuenta que entró aquí, con una llave derivada del valor `local`
 *    de su clave personal (ADR 0014): permite entrar sin conexión;
 *  - una vez con la clave del equipo `K`: tras entrar con conexión, abre `D`
 *    aunque la persona nunca haya entrado en este PC o haya cambiado su clave.
 *
 * Al abrirse, abre el motor y el almacenamiento cifrados (`sealed.js`) y avisa
 * con `onOpen` para cargar los datos.
 */
import { pcKeys, deriveAesKey, seal, unseal, toB64, fromB64 } from './sealed.js';
import { isRecord } from '../core/guards.js';
import { utf8 } from '../lib/sha256.js';
import { normRecoveryCode } from '../core/pin.js';

/**
 * Estuche: `D` cifrada con una llave derivada.
 * @typedef {{iv: string, ct: string}} Estuche
 * @typedef {{
 *   v: 1,
 *   equipo?: Estuche,
 *   cuentas: Record<string, Estuche>,
 *   dispositivo?: Estuche,
 *   pin?: Estuche,
 *   pinSalt?: string,
 *   recuperacion?: Estuche,
 *   recSalt?: string,
 * }} ArchivoLlave
 */

const PIN_PBKDF2_ITER = 100_000;

/** @param {string} hex */
const fromHex = (hex) => Uint8Array.from(hex.match(/../g) || [], (h) => parseInt(h, 16));
/** @param {number} n */
const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

/** Deriva una llave AES-GCM de 256 bits desde un PIN o código de recuperación (PBKDF2 nativo). @param {string} secret @param {string} saltB64 */
async function deriveSecretKey(secret, saltB64) {
  const base = await globalThis.crypto.subtle.importKey('raw', /** @type {BufferSource} */ (utf8(secret)), 'PBKDF2', false, ['deriveKey']);
  return globalThis.crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: /** @type {BufferSource} */ (fromB64(saltB64)), iterations: PIN_PBKDF2_ITER },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

/** Genera una llave AES-GCM de dispositivo no extraíble. */
const generateDeviceKey = () => globalThis.crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);

/** @param {Uint8Array} raw @param {CryptoKey} key @param {string} label @returns {Promise<Estuche>} */
async function wrap(raw, key, label) {
  const { iv, ct } = await seal(key, `pc|${label}`, raw);
  return { iv: toB64(iv), ct: toB64(ct) };
}

/**
 * Abre un estuche; null si la llave no corresponde.
 * @param {Estuche | undefined} e @param {CryptoKey} key @param {string} label
 */
async function unwrap(e, key, label) {
  if (!e) return null;
  try {
    const raw = await unseal(key, `pc|${label}`, fromB64(e.iv), fromB64(e.ct));
    return raw.length === 32 ? raw : null;
  } catch {
    return null;
  }
}

/** @param {string} localHex valor `local` de la clave personal */
const accountKey = (localHex) => deriveAesKey(fromHex(localHex), 'cuenta');
/** @param {string} teamKeyB64 clave del equipo */
const teamKey = (teamKeyB64) => deriveAesKey(fromB64(teamKeyB64), 'equipo');

/** @param {unknown} v @returns {v is ArchivoLlave} */
const isFile = (v) => isRecord(v) && v.v === 1 && isRecord(v.cuentas) && (isRecord(v.equipo) || isRecord(v.dispositivo) || isRecord(v.pin));

/**
 * @param {{
 *   storage: import('./store.js').KeyValueStorage,
 *   name: string,
 *   targets: {open: (k: import('./sealed.js').PcKeys) => Promise<unknown>}[],
 *   deviceKey?: import('./deviceKey.js').DeviceKeyStore | null,
 *   onOpen?: (o: {first: boolean}) => Promise<void> | void,
 * }} o `storage`: el almacenamiento sin cifrar; `name`: clave del archivo; `targets`: lo que se abre con la llave.
 */
export function createPcVault({ storage, name, targets, deviceKey = null, onOpen = () => {} }) {
  /** @returns {ArchivoLlave | null} */
  const read = () => {
    try {
      const v = JSON.parse(storage.getItem(name) || 'null');
      return isFile(v) ? v : null;
    } catch {
      return null;
    }
  };
  /** @param {ArchivoLlave} file */
  const write = (file) => storage.setItem(name, JSON.stringify(file));
  /** Llave abierta, solo en memoria. @type {Uint8Array | null} */
  let raw = null;

  /**
   * Deja al día los estuches de esta cuenta y del equipo (sin estuche de dispositivo ni PIN).
   * @param {ArchivoLlave | null} file @param {Uint8Array} d @param {{kTeam: CryptoKey, kAccount: CryptoKey, uid: string}} o
   */
  async function renew(file, d, { kTeam, kAccount, uid }) {
    write({
      v: 1,
      equipo: await wrap(d, kTeam, 'equipo'),
      cuentas: { ...(file?.cuentas || {}), [uid]: await wrap(d, kAccount, uid) },
    });
    await deviceKey?.remove().catch(() => {});
  }

  /** @param {Uint8Array} d @param {boolean} first */
  async function activate(d, first) {
    raw = d;
    const keys = await pcKeys(d);
    for (const t of targets) await t.open(keys);
    await onOpen({ first });
  }

  /** Abre el estuche de dispositivo si existe y hay llave de dispositivo. @param {ArchivoLlave | null} file */
  async function unwrapDevice(file) {
    if (!file?.dispositivo || !deviceKey) return null;
    const kDev = await deviceKey.get().catch(() => null);
    return kDev ? unwrap(file.dispositivo, kDev, 'dispositivo') : null;
  }

  return {
    /** clear: sin llave todavía · locked: falta abrirla · open: abierta. @returns {'clear' | 'locked' | 'open'} */
    get state() {
      return raw ? 'open' : read() ? 'locked' : 'clear';
    },

    /** ¿Existe llave guardada con estuche de dispositivo (se abre sola al arrancar)? */
    get hasDeviceEnvelope() {
      return Boolean(read()?.dispositivo);
    },

    /**
     * Cifra los datos locales aunque no haya cuentas ni PIN: crea o abre la
     * llave del PC envuelta con una llave no extraíble del dispositivo en IndexedDB.
     * @returns {Promise<boolean>} true si la bóveda quedó abierta; false si exige PIN o cuenta
     */
    async ensureLocalEncryption() {
      if (raw) return true;
      const file = read();
      if (file) {
        const d = await unwrapDevice(file);
        if (!d) return false;
        await activate(d, false);
        return true;
      }
      if (!deviceKey) return false;
      const kDev = await generateDeviceKey();
      await deviceKey.set(kDev);
      const d = randomBytes(32);
      write({ v: 1, dispositivo: await wrap(d, kDev, 'dispositivo'), cuentas: {} });
      await activate(d, true);
      return true;
    },

    /**
     * Protege la llave del PC con el PIN y su código de recuperación (y opcionalmente
     * la clave del equipo si hay sincronización). Elimina el estuche de dispositivo.
     * @param {{pin: string | number, recoveryCode: string, teamKeyB64?: string}} o
     */
    async protectWithPin({ pin, recoveryCode, teamKeyB64 }) {
      const first = !raw;
      const d = raw || randomBytes(32);
      const pinSalt = toB64(randomBytes(16));
      const recSalt = toB64(randomBytes(16));
      const [kPin, kRec] = await Promise.all([
        deriveSecretKey(String(pin), pinSalt),
        deriveSecretKey(normRecoveryCode(recoveryCode), recSalt),
      ]);
      const [pinEnv, recEnv, equipo] = await Promise.all([
        wrap(d, kPin, 'pin'),
        wrap(d, kRec, 'recuperacion'),
        teamKeyB64 ? teamKey(teamKeyB64).then((k) => wrap(d, k, 'equipo')) : Promise.resolve(undefined),
      ]);
      write({ v: 1, pin: pinEnv, pinSalt, recuperacion: recEnv, recSalt, ...(equipo ? { equipo } : {}), cuentas: {} });
      await deviceKey?.remove().catch(() => {});
      if (first) await activate(d, true);
    },

    /**
     * Abre la llave del PC con el PIN configurado.
     * @param {string | number} pin
     * @returns {Promise<boolean>}
     */
    async unlockWithPin(pin) {
      if (raw) return true;
      const file = read();
      if (!file?.pin || !file.pinSalt) return false;
      const d = await unwrap(file.pin, await deriveSecretKey(String(pin), file.pinSalt), 'pin');
      if (!d) return false;
      await activate(d, false);
      return true;
    },

    /**
     * Abre la llave del PC con el código de recuperación o la clave del equipo.
     * @param {{code?: string, teamKeyB64?: string}} o
     * @returns {Promise<boolean>}
     */
    async unlockWithRecovery({ code, teamKeyB64 }) {
      if (raw) return true;
      const file = read();
      if (!file) return false;
      let d =
        code && file.recuperacion && file.recSalt
          ? await unwrap(file.recuperacion, await deriveSecretKey(normRecoveryCode(code), file.recSalt), 'recuperacion')
          : null;
      if (!d && teamKeyB64 && file.equipo) d = await unwrap(file.equipo, await teamKey(teamKeyB64), 'equipo');
      if (!d) return false;
      await activate(d, false);
      return true;
    },

    /**
     * Al quitar el PIN (sin cuentas): re-envuelve la llave del PC con una llave
     * de dispositivo no extraíble para que los datos locales sigan siempre cifrados.
     */
    async unprotectPin() {
      if (!raw || !deviceKey) return;
      const kDev = await generateDeviceKey();
      await deviceKey.set(kDev);
      write({ v: 1, dispositivo: await wrap(raw, kDev, 'dispositivo'), cuentas: {} });
    },

    /**
     * Tras entrar CON conexión: abre la llave (con el estuche de la cuenta o el
     * del equipo) o la crea si este PC aún no tiene, y deja al día los estuches.
     * @param {{teamKeyB64: string, uid: string, local: string}} o
     * @returns {Promise<void>}
     * @throws {Error} si existe una llave que ni la cuenta ni el equipo abren
     */
    async unlockOnline({ teamKeyB64, uid, local }) {
      const file = read();
      const [kAccount, kTeam] = await Promise.all([accountKey(local), teamKey(teamKeyB64)]);
      if (raw) {
        await renew(file, raw, { kTeam, kAccount, uid });
        return;
      }
      if (!file) {
        // Primera vez: llave nueva. El archivo se guarda ANTES de cifrar nada con ella.
        const d = randomBytes(32);
        await renew(null, d, { kTeam, kAccount, uid });
        return activate(d, true);
      }
      const d =
        (await unwrap(file.cuentas[uid], kAccount, uid)) || (await unwrap(file.equipo, kTeam, 'equipo')) || (await unwrapDevice(file));
      if (!d) throw new Error('No se pudieron abrir los datos guardados en este PC (cambió la clave del equipo). Avisa al administrador.');
      await renew(file, d, { kTeam, kAccount, uid });
      return activate(d, false);
    },

    /**
     * Sin conexión: abre la llave con el estuche de la cuenta.
     * @param {{uid: string, local: string}} o
     * @returns {Promise<'ok' | 'wrong' | 'missing'>} `wrong`: clave incorrecta;
     *   `missing`: la cuenta aún no entró con conexión en este PC.
     */
    async unlockOffline({ uid, local }) {
      if (raw) return 'ok';
      const file = read();
      if (!file?.cuentas[uid]) return 'missing';
      const d = await unwrap(file.cuentas[uid], await accountKey(local), uid);
      if (!d) return 'wrong';
      await activate(d, false);
      return 'ok';
    },

    /**
     * Quita estuches de cuentas: las que no están en `keep` (o solo `uid`, si se da).
     * Se usa al desactivar una cuenta o quitarla de este PC: deja de poder abrir
     * los datos sin conexión. No necesita la llave abierta.
     * @param {{uid?: string, keep?: string[]}} o
     */
    forget({ uid, keep }) {
      const file = read();
      if (!file) return;
      const cuentas = { ...file.cuentas };
      for (const id of Object.keys(cuentas)) if (id === uid || (keep && !keep.includes(id))) delete cuentas[id];
      if (Object.keys(cuentas).length !== Object.keys(file.cuentas).length) write({ ...file, cuentas });
    },

    /**
     * Tras cambiar la clave: rehace el estuche de la cuenta (el anterior deja de servir).
     * @param {{uid: string, local: string}} o
     */
    async rewrap({ uid, local }) {
      const file = read();
      if (!raw || !file) return;
      write({ ...file, cuentas: { ...file.cuentas, [uid]: await wrap(raw, await accountKey(local), uid) } });
    },

    /**
     * Tras rotar la llave del equipo `K` (M-12): rehace el estuche del equipo y
     * conserva solo la cuenta del administrador que ejecutó la rotación.
     * @param {{teamKeyB64: string, keepUid?: string}} o
     */
    async rewrapTeamKey({ teamKeyB64, keepUid }) {
      const file = read();
      if (!raw || !file) return;
      const kTeam = await teamKey(teamKeyB64);
      const cuentas = keepUid && file.cuentas[keepUid] ? { [keepUid]: file.cuentas[keepUid] } : {};
      write({ ...file, equipo: await wrap(raw, kTeam, 'equipo'), cuentas });
    },
  };
}
