/**
 * Almacén de llave de dispositivo no extraíble en IndexedDB.
 *
 * Permite cifrar los datos locales desde el primer uso (antes de configurar
 * PIN o cuentas de usuario) sin guardar bytes de llave legibles en localStorage:
 * la llave AES-GCM se crea con `extractable: false` y el navegador la conserva
 * en una base IndexedDB aparte (`<db>-llave`). Al activar PIN o cuentas, esta
 * llave se elimina y la bóveda pasa a exigir secreto al abrir.
 */

const STORE = 'claves';
const KEY_ID = 'dispositivo';

/**
 * @typedef {{
 *   get: () => Promise<CryptoKey | null>,
 *   set: (key: CryptoKey) => Promise<void>,
 *   remove: () => Promise<void>,
 * }} DeviceKeyStore
 */

/**
 * Abre (o crea) la base IndexedDB dedicada a la llave del dispositivo.
 * @param {string} dbName
 * @param {IDBFactory} [idb]
 * @returns {Promise<IDBDatabase>}
 */
function openKeyDb(dbName, idb = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const req = idb.open(`${dbName}-llave`, 1);
    req.onupgradeneeded = () => {
      if (!req.result.objectStoreNames.contains(STORE)) req.result.createObjectStore(STORE);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Almacén de llave de dispositivo respaldado por IndexedDB.
 * @param {string} dbName
 * @param {IDBFactory} [idb]
 * @returns {DeviceKeyStore}
 */
export function idbDeviceKeyStore(dbName, idb = globalThis.indexedDB) {
  /** @template T @param {IDBTransactionMode} mode @param {(s: IDBObjectStore) => IDBRequest<T>} fn */
  const run = async (mode, fn) => {
    const db = await openKeyDb(dbName, idb);
    try {
      return await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, mode);
        const req = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(/** @type {T} */ (req.result));
        t.onerror = () => reject(t.error);
      });
    } finally {
      db.close();
    }
  };
  return {
    get: async () => (await run('readonly', (s) => s.get(KEY_ID))) || null,
    set: async (key) => {
      await run('readwrite', (s) => s.put(key, KEY_ID));
    },
    remove: async () => {
      await run('readwrite', (s) => s.delete(KEY_ID));
    },
  };
}
