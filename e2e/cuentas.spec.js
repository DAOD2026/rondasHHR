import { test, expect } from './fixtures.js';
import { tab, bootstrapAccount, loginAccount as login, syncNow, fillPatient, registerPatient, save, ajustes } from './helpers.js';
import { totpAt } from '../src/lib/totp.js';

const RUT = '31.234.565-K';
const NOMBRE = 'Dra. Admin Prueba';

/** Completa el enrolamiento obligatorio de Google Authenticator (QR + 6 dígitos + códigos de respaldo). */
async function completeTotpEnrollment(page) {
  await expect(page.locator('#totpSetupForm')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('#totpQr')).toHaveAttribute('src', /^data:image\/svg\+xml;base64,/);
  const rawKey = (await page.locator('#totpManual').textContent()) || '';
  const secret = rawKey.replace(/\s+/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  await page.locator('#totpSetupCode').fill(totpAt(secret, Date.now()));
  await page.locator('#totpSetupGo').click();
  await expect(page.locator('#totpCodesForm')).toBeVisible({ timeout: 20_000 });
  const codesText = (await page.locator('#totpCodesList').textContent()) || '';
  const backups = codesText.match(/[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}/g) || [];
  expect(backups).toHaveLength(8);
  await page.locator('#totpCodesDone').click();
  await expect(page.locator('#loginDlg')).toBeHidden();
  return { secret, backups };
}

/** Completa el paso 2 de ingreso (código de 6 dígitos o código de respaldo). */
async function submitTotp(page, code) {
  await expect(page.locator('#totpForm')).toBeVisible({ timeout: 20_000 });
  await page.locator('#totpCode').fill(code);
  await page.locator('#totpGo').click();
}

/** Inicializa el servidor local con el primer administrador (sin contraseña de equipo). */
async function bootstrapAdmin(page) {
  await page.goto('/');
  const { claveInicial } = await bootstrapAccount(page, { rut: RUT, nombre: NOMBRE, require2fa: 'all', reset: true });
  expect(claveInicial).toBe('31234565');
  await page.reload();
  return claveInicial;
}

test('cuentas: bootstrap local sin clave de equipo, clave inicial RUT sin DV, 2FA, cifrado en reposo y bloqueo que limpia memoria', async ({
  browser,
}) => {
  const [ca, cb, cc] = await Promise.all([browser.newContext(), browser.newContext(), browser.newContext()]);
  const [A, B, C] = await Promise.all([ca.newPage(), cb.newPage(), cc.newPage()]);

  // A entra directo con su RUT y clave inicial (RUT sin dígito verificador).
  const adminTemp = await bootstrapAdmin(A);
  await login(A, RUT, 'clave-erronea');
  await expect(A.locator('#loginErr')).toContainText('incorrectos');
  await login(A, RUT, adminTemp);
  await expect(A.locator('#pwForm')).toBeVisible();
  await expect(A.locator('#pwHint')).toContainText(NOMBRE);
  // La clave nueva cumple las reglas.
  await expect(A.locator('#pwRules')).toContainText('8 caracteres');
  await A.locator('#pwNew').fill('abcdefgh');
  await A.locator('#pwNew2').fill('abcdefgh');
  await A.locator('#pwGo').click();
  await expect(A.locator('#loginErr')).toContainText('mayúscula');
  await A.locator('#pwNew').fill('Ojo20266');
  await A.locator('#pwNew2').fill('Ojo20266');
  await A.locator('#pwGo').click();
  await expect(A.locator('#loginErr')).toContainText('símbolo');
  await A.locator('#pwNew').fill('Ojo#2026');
  await A.locator('#pwNew2').fill('Ojo#2026');
  await A.locator('#pwGo').click();
  const { secret, backups } = await completeTotpEnrollment(A);
  await expect(A.locator('#userChip')).toContainText(NOMBRE);
  await expect(A.locator('#syncBadge')).toHaveText('Sincronizado', { timeout: 20_000 });
  // Una sola identidad: con cuentas activas se oculta Perfiles manuales y la cuenta aparece sola en Médico.
  await ajustes(A, 'Listas');
  await expect(A.locator('#medCard')).toBeHidden();
  await tab(A, 'Atención');
  await expect(A.locator('#medicoSel')).toContainText(NOMBRE);
  // Lo que registra queda a nombre de la cuenta (identidad verificada).
  await fillPatient(A, { nombre: 'Paciente Con Cuenta' });
  await save(A);
  await A.locator('#histCard summary').click();
  await expect(A.locator('#histList')).toContainText(NOMBRE);
  await syncNow(A);

  // B entra en otro PC con RUT + clave + 2FA y recibe automáticamente al paciente.
  await B.goto('/');
  await expect(B.locator('#loginDlg')).toBeVisible({ timeout: 20_000 });
  await login(B, RUT, 'Ojo#2026');
  await submitTotp(B, totpAt(secret, Date.now() + 30_000));
  await expect(B.locator('#loginDlg')).toBeHidden();
  await syncNow(B);
  await tab(B, 'Pacientes');
  await expect(B.locator('#regList')).toContainText('Paciente Con Cuenta');

  // C, un PC nuevo: el servidor dice que hay cuentas, así que pide entrar (clave + 2FA).
  await C.goto('/');
  await login(C, RUT, 'Mala123');
  await expect(C.locator('#loginErr')).toContainText('incorrectos');
  await C.locator('#loginPass').fill('Ojo#2026');
  await C.locator('#loginGo').click();
  await submitTotp(C, backups[0]);
  await expect(C.locator('#loginDlg')).toBeHidden();
  await syncNow(C);
  await tab(C, 'Pacientes');
  await expect(C.locator('#regList')).toContainText('Paciente Con Cuenta');
  // Los datos de este PC (y cuentas locales v2) quedaron cifrados con la clave personal (ADR 0016 y ADR 0017).
  const disk = await C.evaluate(async () => {
    const keys = Object.keys(localStorage);
    const db = await new Promise((ok) => (indexedDB.open('hhr-rondas-oftalmologia').onsuccess = (e) => ok(e.target.result)));
    const docs = await new Promise(
      (ok) => (db.transaction('atenciones').objectStore('atenciones').getAll().onsuccess = (e) => ok(e.target.result)),
    );
    return {
      pcKey: keys.some((k) => k.endsWith('llave_pc_v1')),
      sync: localStorage.getItem(keys.find((k) => k.endsWith('sync_v1'))),
      localAccounts: localStorage.getItem(keys.find((k) => k.endsWith('cuentas_locales_v1'))),
      docs: JSON.stringify(docs),
    };
  });
  expect(disk.pcKey).toBe(true);
  expect(disk.sync).toMatch(/^enc1:/);
  expect(disk.localAccounts).toContain('"v":2');
  expect(disk.localAccounts).not.toContain('31234565');
  expect(disk.localAccounts).not.toContain('Admin Prueba');
  expect(disk.localAccounts).not.toContain(secret);
  expect(disk.docs).not.toContain('Paciente Con Cuenta');
  expect(disk.docs).toContain('"ct"'); // hay atenciones guardadas, cifradas
  // Recargar pide la clave y 2FA (la llave del PC no se guarda en ningún lado); al entrar, vuelven los datos.
  await C.reload();
  await expect(C.locator('#loginDlg')).toBeVisible();
  await expect(C.locator('#regList')).not.toContainText('Paciente Con Cuenta');
  await login(C, RUT, 'Ojo#2026');
  await submitTotp(C, backups[1]);
  await expect(C.locator('#loginDlg')).toBeHidden();
  await expect(C.locator('#userChip')).toContainText(NOMBRE);
  await tab(C, 'Pacientes');
  await expect(C.locator('#regList')).toContainText('Paciente Con Cuenta');

  // Bloquear (M-05): cierra sesión real, recarga y limpia memoria/DOM (no solo oculta con CSS).
  await C.locator('#userChip').click();
  await C.getByRole('menuitem', { name: /Bloquear/ }).click();
  await expect(C.locator('#loginDlg')).toBeVisible({ timeout: 20_000 });
  await expect(C.locator('#regList')).not.toContainText('Paciente Con Cuenta');
  await login(C, RUT, 'Ojo#2026');
  await submitTotp(C, backups[2]);
  await expect(C.locator('#loginDlg')).toBeHidden();
  await tab(C, 'Pacientes');
  await expect(C.locator('#regList')).toContainText('Paciente Con Cuenta');

  // Cerrar sesión y entrar SIN conexión con clave + Google Authenticator local.
  await C.locator('#userChip').click();
  await C.getByRole('menuitem', { name: 'Cerrar sesión' }).click();
  await expect(C.locator('#loginDlg')).toBeVisible();
  await cc.setOffline(true);
  await login(C, RUT, 'Ojo#2026');
  await submitTotp(C, totpAt(secret, Date.now()));
  await expect(C.locator('#loginDlg')).toBeHidden();
  await expect(C.locator('#toast')).toContainText('Sin conexión');
  // Al volver la conexión, pide el código 2FA para reconectar y sincronizar.
  await cc.setOffline(false);
  await submitTotp(C, backups[3]);
  await expect(C.locator('#loginDlg')).toBeHidden();
  await syncNow(C);
  await Promise.all([ca.close(), cb.close(), cc.close()]);
});

/** PC con las cuentas activadas y el administrador ya con su clave y 2FA. */
async function adminReady(page) {
  const temp = await bootstrapAdmin(page);
  await login(page, RUT, temp);
  await page.locator('#pwNew').fill('Ojo#2026');
  await page.locator('#pwNew2').fill('Ojo#2026');
  await page.locator('#pwGo').click();
  return completeTotpEnrollment(page);
}

test('usuarios: el administrador crea, restablece y desactiva cuentas; siempre queda un administrador', async ({ browser }) => {
  const [ca, cb] = await Promise.all([browser.newContext(), browser.newContext()]);
  const [A, B] = await Promise.all([ca.newPage(), cb.newPage()]);
  await adminReady(A);
  await ajustes(A, 'Administración');
  const card = A.locator('#usersCard');
  await expect(card).toBeVisible();
  await expect(card.locator('#usersList')).toContainText(NOMBRE);
  // Alta de una administrativa: genera clave temporal aleatoria (no el RUT).
  await A.locator('#usersAdd').click();
  await A.locator('#dlg_rut').fill('11.111.111-1');
  await A.locator('#dlg_nombres').fill('Ana Admisión');
  await A.locator('#dlg_rol').selectOption('administrativo');
  await A.locator('#dlgOk').click();
  await expect(A.locator('#msgTitle')).toHaveText('Cuenta creada', { timeout: 20_000 });
  const anaTemp1 = await A.locator('#msgCopy').inputValue();
  expect(anaTemp1).toBe('11111111');
  await A.locator('#msgOk').click();
  await expect(card.locator('#usersList')).toContainText('Ana Admisión');
  await expect(card.locator('#usersList')).toContainText('Clave inicial');
  // RUT repetido.
  await A.locator('#usersAdd').click();
  await A.locator('#dlg_rut').fill('11111111-1');
  await A.locator('#dlg_nombres').fill('Otra Persona');
  await A.locator('#dlgOk').click();
  await expect(A.locator('#dlgErr')).toHaveText('Ya existe una cuenta con ese RUT.');
  await A.locator('#dlg').getByRole('button', { name: 'Cancelar' }).click();

  // Ana entra en otro PC con la clave temporal aleatoria, crea su clave y activa Google Authenticator.
  await B.goto('/');
  await login(B, '11.111.111-1', anaTemp1);
  await B.locator('#pwNew').fill('Admis#01');
  await B.locator('#pwNew2').fill('Admis#01');
  await B.locator('#pwGo').click();
  const anaMfa = await completeTotpEnrollment(B);
  await expect(B.locator('#userChip')).toContainText('Ana Admisión');
  await tab(B, 'Ajustes');
  await expect(B.locator('#usersCard')).toBeHidden();

  // El administrador no puede quitarse el rol siendo el único.
  const me = card.locator('.prow', { hasText: NOMBRE });
  await me.getByRole('button', { name: /Editar/ }).click();
  await A.locator('#dlg_admin').selectOption('no');
  await A.locator('#dlgOk').click();
  await expect(A.locator('#msgDlg')).toContainText('al menos un administrador', { timeout: 20_000 });
  await A.locator('#msgDlg').getByRole('button').first().click();

  // Desactivar a Ana: su sesión se corta y ya no puede entrar.
  const ana = card.locator('.prow', { hasText: 'Ana Admisión' });
  await ana.getByRole('button', { name: 'Desactivar' }).click();
  await A.locator('#msgDlg').getByRole('button', { name: 'Desactivar' }).click();
  await expect(ana).toContainText('Desactivada', { timeout: 20_000 });
  await B.locator('#syncBadge').click();
  await expect(B.locator('#loginDlg')).toBeVisible({ timeout: 20_000 });
  await expect(B.locator('#loginErr')).toContainText('desactivada');
  // Reactivar, restablecer clave (nueva clave temporal aleatoria) y restablecer 2FA.
  await ana.getByRole('button', { name: 'Reactivar' }).click();
  await expect(ana).not.toContainText('Desactivada', { timeout: 20_000 });
  await ana.getByRole('button', { name: 'Restablecer 2FA' }).click();
  await A.locator('#msgDlg').getByRole('button', { name: 'Restablecer 2FA' }).click();
  await expect(ana).toContainText('Sin 2FA', { timeout: 20_000 });
  await ana.getByRole('button', { name: /Restablecer la clave/ }).click();
  await A.locator('#msgDlg').getByRole('button', { name: 'Restablecer' }).click();
  await expect(A.locator('#msgTitle')).toHaveText('Clave restablecida', { timeout: 20_000 });
  const anaTemp2 = await A.locator('#msgCopy').inputValue();
  expect(anaTemp2).toBe('11111111');
  await A.locator('#msgOk').click();
  await expect(ana).toContainText('Clave inicial', { timeout: 20_000 });
  await login(B, '11.111.111-1', anaTemp2);
  await expect(B.locator('#pwForm')).toBeVisible();
  expect(anaMfa.backups).toHaveLength(8);
  await Promise.all([ca.close(), cb.close()]);
});

/** Crea una cuenta desde el panel de usuarios (el administrador ya está en Ajustes) y devuelve su clave temporal. */
async function createUser(page, { rut, nombre, rol }) {
  await page.locator('#usersAdd').click();
  await page.locator('#dlg_rut').fill(rut);
  await page.locator('#dlg_nombres').fill(nombre);
  await page.locator('#dlg_rol').selectOption(rol);
  await page.locator('#dlgOk').click();
  await expect(page.locator('#msgTitle')).toHaveText('Cuenta creada', { timeout: 20_000 });
  const tempPassword = await page.locator('#msgCopy').inputValue();
  await page.locator('#msgOk').click();
  return tempPassword;
}

test('permisos: una administrativa ve las atenciones sin editarlas, hace el ingreso y no descarga respaldos ni nóminas', async ({
  browser,
}) => {
  const [ca, cb] = await Promise.all([browser.newContext(), browser.newContext()]);
  const [A, B] = await Promise.all([ca.newPage(), cb.newPage()]);
  await adminReady(A);
  await fillPatient(A, { nombre: 'Paciente Clínico' });
  await A.locator('#plan').fill('Control en 6 meses');
  await save(A);
  await syncNow(A);
  await ajustes(A, 'Administración');
  const anaTemp = await createUser(A, { rut: '11.111.111-1', nombre: 'Ana Admisión', rol: 'administrativo' });

  await B.goto('/');
  await login(B, '11.111.111-1', anaTemp);
  await B.locator('#pwNew').fill('Admis#01');
  await B.locator('#pwNew2').fill('Admis#01');
  await B.locator('#pwGo').click();
  await completeTotpEnrollment(B);
  await syncNow(B);
  // Ve la atención, en solo lectura.
  await tab(B, 'Pacientes');
  await B.locator('#regList .pmain', { hasText: 'Paciente Clínico' }).click();
  await expect(B.locator('#patNew')).toBeHidden();
  await expect(B.locator('#patAttentions [data-a="del"]')).toBeHidden();
  await B.locator('#patAttentions .pmain').first().click();
  await expect(B.locator('#roBanner')).toBeVisible();
  await expect(B.locator('#plan')).toHaveValue('Control en 6 meses');
  await expect(B.locator('#plan')).toBeDisabled();
  await expect(B.locator('#paciente_nombre')).toBeDisabled();
  await expect(B.locator('#bSave')).toBeHidden();
  await expect(B.locator('#attAdd')).toBeHidden();
  // Puede descargar el PDF.
  await expect(B.locator('#bForms')).toBeVisible();
  await expect(B.locator('#bForms')).toBeDisabled();
  await B.locator('#bPdf').click();
  await expect(B.getByRole('menuitem', { name: /^Constancia GES|^IPD|^Receta para lentes/ })).toHaveCount(0);
  const [pdf] = await Promise.all([B.waitForEvent('download'), B.getByRole('menuitem', { name: /^PDF Hoja/ }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/\.pdf$/);
  // Hace el ingreso desde Pacientes.
  await registerPatient(B, { nombre: 'Paciente Ingresado Por Admisión', queue: true });
  await expect(B.locator('#regList')).toContainText('Paciente Ingresado Por Admisión');
  // No cambia ajustes ni descarga respaldos, tabla de correspondencia, nómina nominal o PDFs masivos (M-02).
  await tab(B, 'Reportes');
  await expect(B.locator('#anKey')).toBeHidden();
  await B.locator('#repDownload').click();
  const bMenu = B.getByRole('menu', { name: 'Descargar' });
  await expect(bMenu.getByRole('menuitem')).toHaveCount(3);
  await expect(bMenu.getByRole('menuitem', { name: /Nómina nominal|PDF de cada atención/ })).toHaveCount(0);
  await B.keyboard.press('Escape');
  await ajustes(B, 'Listas');
  await expect(B.locator('#ajt-admin')).toBeHidden();
  for (const [sec, ids] of [
    ['Listas', ['#ajAdd', '#medAdd', '#opAdd']],
    ['Datos', ['#bkExp', '#bkImpBtn']],
  ]) {
    await ajustes(B, sec);
    for (const id of ids) await expect(B.locator(id)).toBeHidden();
  }
  // El administrador (médico) sí edita.
  await tab(A, 'Atención');
  await expect(A.locator('#roBanner')).toBeHidden();
  await expect(A.locator('#plan')).toBeEnabled();

  // Registro de accesos: lo que abrió y descargó Ana, con el nombre del paciente.
  await syncNow(B); // envía los eventos pendientes (la cola está cifrada en el PC: se espera a verlos en el servidor)
  await ajustes(A, 'Administración');
  await expect(A.locator('#auditCard')).toBeVisible();
  const result = A.locator('#audResult');
  await expect
    .poll(
      async () => {
        await A.locator('#audLoad').click();
        await expect(result).toContainText('Sesiones', { timeout: 20_000 });
        await A.locator('#audUser').selectOption({ label: 'Ana Admisión' });
        return result.textContent();
      },
      { timeout: 30_000 },
    )
    .toContain('Descargó el PDF');
  await expect(result).toContainText('Abrió la ficha');
  await expect(result).toContainText('Abrió la atención');
  await expect(result).toContainText('Descargó el PDF');
  await expect(result).toContainText('Ingresó un paciente');
  await expect(result).toContainText('Paciente Clínico');
  await expect(result).toContainText('Guardó cambios'); // su ingreso
  await A.locator('#audGroup').selectOption('sesiones');
  await expect(result).toContainText('Inició sesión');
  const [xlsx] = await Promise.all([A.waitForEvent('download'), A.locator('#audXlsx').click()]);
  expect(xlsx.suggestedFilename()).toMatch(/^registro_accesos_.*\.xlsx$/);
  // Ana no ve el registro.
  await expect(B.locator('#auditCard')).toBeHidden();

  // M-09: crear cuenta visitante con fecha de vencimiento vencida -> etiqueta «Cuenta vencida» y bloqueo de ingreso.
  await ajustes(A, 'Administración');
  await A.locator('#usersAdd').click();
  await A.locator('#dlg_rut').fill('19.999.999-0');
  await A.locator('#dlg_nombres').fill('Dr. Ronda Vencida');
  await A.locator('#dlg_expira').fill('2020-01-01');
  await A.locator('#dlgOk').click();
  await expect(A.locator('#msgDlg')).toBeVisible({ timeout: 20_000 });
  await expect(A.locator('#msgTitle')).toHaveText('Cuenta creada', { timeout: 20_000 });
  const expiredTemp = await A.locator('#msgCopy').inputValue();
  await A.locator('#msgOk').click();
  await expect(A.locator('#usersList')).toContainText('Dr. Ronda Vencida');
  await expect(A.locator('#usersList')).toContainText('Cuenta vencida');

  const cc = await browser.newContext();
  const C = await cc.newPage();
  await C.goto('/');
  await login(C, '19.999.999-0', expiredTemp);
  await expect(C.locator('#loginErr')).toContainText('venció', { timeout: 20_000 });

  await Promise.all([ca.close(), cb.close(), cc.close()]);
});

test('primer inicio web: un servidor local nuevo permite crear el primer administrador desde el navegador', async ({ browser }) => {
  const [ca, cb] = await Promise.all([browser.newContext(), browser.newContext()]);
  const [A, B] = await Promise.all([ca.newPage(), cb.newPage()]);
  await A.goto('/');
  const resetRes = await A.request.post('/__test__/reset', { data: { firstRun: true, require2fa: 'off' } });
  expect(resetRes.ok()).toBe(true);
  // Aunque el navegador guardara cuentas activas de una instalación anterior, al abrir un servidor nuevo cambia a primer inicio.
  await A.evaluate(() => localStorage.setItem('oft_cuentas_activas_v1', 'true'));
  await A.reload();

  // Aparece directamente la pantalla «Crear primer administrador».
  await expect(A.locator('#loginDlg')).toBeVisible({ timeout: 20_000 });
  await expect(A.locator('#loginTitle')).toHaveText('Crear primer administrador');
  await expect(A.locator('#initForm')).toBeVisible();
  await A.locator('#initRut').fill(RUT);
  await A.locator('#initNombre').fill('Dra. Primer Inicio');
  await A.locator('#initPass').fill('Rondas#2026');
  await A.locator('#initPass2').fill('Rondas#2026');
  await A.locator('#initGo').click();

  // Entra directamente como administradora y sincroniza sin pedir 2FA ni clave de equipo.
  await expect(A.locator('#loginDlg')).toBeHidden({ timeout: 20_000 });
  await expect(A.locator('#userChip')).toContainText('Dra. Primer Inicio');
  await expect(A.locator('#syncBadge')).toHaveText('Sincronizado', { timeout: 20_000 });
  await ajustes(A, 'Administración');
  await expect(A.locator('#usersCard')).toBeVisible();

  // En otro PC ya nunca aparece «Crear primer administrador», solo el ingreso normal.
  await B.goto('/');
  await expect(B.locator('#loginTitle')).toHaveText('Ingresar', { timeout: 20_000 });
  await expect(B.locator('#initForm')).toBeHidden();
  await expect(B.locator('#loginForm')).toBeVisible();
  await Promise.all([ca.close(), cb.close()]);
});
