/**
 * Bloqueo por inactividad y botón de candado para sesiones con cuenta.
 * Al bloquear cierra realmente la sesión y recarga la app: libera la llave
 * local del PC y borra los datos de la memoria y del DOM.
 */
import { $ } from './dom.js';

const ACTIVITY = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart', 'input', 'scroll'];
/** Cada cuánto se revisa la inactividad y se comparte la actividad entre pestañas. */
const TICK_MS = 5_000;

/** @param {import('./context.js').AppContext} ctx */
export function createLock(ctx) {
  const { store } = ctx;
  const st = { locked: false, last: Date.now() };
  const session = () => (ctx.accounts?.user ? ctx.accounts : null);

  /** @param {{broadcast?: boolean, reason?: 'bloqueo' | 'inactividad'}} [o] */
  function lock({ broadcast = true, reason = 'bloqueo' } = {}) {
    const accounts = session();
    if (!accounts || ctx.practice || st.locked) return;
    st.locked = true;
    document.documentElement.classList.add('locked');
    if (broadcast) ctx.persist(() => store.saveLockSignal(Date.now()));
    accounts.event('sesion.bloqueo');
    void accounts.logout(reason);
  }

  let shared = 0;
  const touch = () => {
    if (st.locked) return;
    st.last = Date.now();
    if (session() && st.last - shared > TICK_MS) {
      shared = st.last;
      ctx.persist(() => store.saveLockActivity(shared));
    }
  };
  for (const ev of ACTIVITY) document.addEventListener(ev, touch, { capture: true, passive: true });
  const idleCheck = () => {
    if (!session() || st.locked) return;
    const minutes = store.loadSessionLockMinutes();
    const last = Math.max(st.last, store.loadLockActivity());
    if (Date.now() - last >= minutes * 60_000) lock({ reason: 'inactividad' });
  };
  setInterval(idleCheck, TICK_MS);
  for (const ev of ['visibilitychange', 'focus', 'pageshow']) window.addEventListener(ev, idleCheck);
  window.addEventListener('storage', (e) => {
    if (e.key === store.lockSignalKey && session()) lock({ broadcast: false });
  });

  $('#lockNow').addEventListener('click', () => lock());

  function render() {
    $('#lockNow').hidden = !session() || ctx.practice;
  }
  render();

  return {
    lock,
    render,
    get state() {
      return { locked: st.locked };
    },
  };
}
