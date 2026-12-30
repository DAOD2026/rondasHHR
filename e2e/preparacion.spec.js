import { test, expect } from './fixtures.js';
import { openApp, tab, ajustes, fillPatient, openPatient } from './helpers.js';

test('modo práctica: datos de ejemplo aparte, sin sincronización, y los reales no cambian', async ({ page }) => {
  await openApp(page);
  await ajustes(page, 'Este equipo');
  await page.locator('#practiceEnter').click();
  await expect(page).toHaveURL(/\?practica/);
  await expect(page.locator('#practiceBar')).toBeVisible();
  // Al abrir (hay perfiles de ejemplo) se pregunta quién registra, antes de empezar a escribir.
  await expect(page.locator('#dlgTitle')).toHaveText('¿Quién registra?');
  await page.locator('#dlg').getByRole('button', { name: 'Continuar' }).click();
  await tab(page, 'Pacientes');
  await expect(page.locator('#regList .pitem')).toHaveCount(6);
  await expect(page.locator('#regPend')).toContainText('Por atender · 5');
  await expect(page.locator('#syncBadge')).toBeHidden();
  // Los archivos descargados se distinguen.
  await openPatient(page, 'Ana Ejemplo Paredes');
  await page.locator('#bPdf').click();
  const [pdf] = await Promise.all([page.waitForEvent('download'), page.getByRole('menuitem', { name: /^PDF Hoja/ }).click()]);
  expect(pdf.suggestedFilename()).toMatch(/^PRACTICA_/);
  // Lo que se haga aquí no toca los datos reales.
  await fillPatient(page, { nombre: 'Paciente Practicado' });
  await page.locator('#bSave').click();
  await expect(page.locator('#toast')).toContainText('Atención guardada');
  await page.locator('#practiceExit').click();
  await expect(page.locator('#practiceBar')).toBeHidden();
  await tab(page, 'Pacientes');
  await expect(page.locator('#regCount')).toHaveText('0');
  // Volver a entrar: lo practicado sigue ahí hasta reiniciar.
  await ajustes(page, 'Este equipo');
  await page.locator('#practiceEnter').click();
  await tab(page, 'Pacientes');
  await expect(page.locator('#regList .prow', { hasText: 'Paciente Practicado' })).toHaveCount(1);
  await page.locator('#practiceReset').click();
  await page.locator('#msgDlg').getByRole('button', { name: 'Reiniciar' }).click();
  await expect(page.locator('#practiceBar')).toBeVisible();
  await tab(page, 'Pacientes');
  await expect(page.locator('#regList .prow', { hasText: 'Paciente Practicado' })).toHaveCount(0);
  await expect(page.locator('#regList .prow', { hasText: 'Ana Ejemplo Paredes' })).toHaveCount(1);
});

test('modo práctica: su perfil de sesión y sus respaldos no se mezclan con los reales', async ({ page }) => {
  await openApp(page);
  // Un perfil real.
  await ajustes(page, 'Listas');
  await page.locator('#medAdd').click();
  await page.locator('#dlg_nombres').fill('Dra. Real');
  await page.locator('#dlg').getByRole('button', { name: 'Guardar' }).click();
  // En práctica se elige (al abrir) un perfil de ejemplo y se descarga un respaldo.
  await ajustes(page, 'Este equipo');
  await page.locator('#practiceEnter').click();
  await expect(page.locator('#dlgTitle')).toHaveText('¿Quién registra?');
  await page.locator('#dlg_perfil').selectOption({ label: 'Dra. Ejemplo · Médico/a' });
  await page.locator('#dlg').getByRole('button', { name: 'Continuar' }).click();
  await fillPatient(page, { nombre: 'Paciente de Práctica' });
  await page.locator('#bSave').click();
  await expect(page.locator('#toast')).toContainText('Atención guardada');
  await ajustes(page, 'Datos');
  const [bk] = await Promise.all([page.waitForEvent('download'), page.locator('#bkExp').click()]);
  expect(bk.suggestedFilename()).toMatch(/^PRACTICA_respaldo/);
  const bkPath = await bk.path();
  await page.locator('#practiceExit').click();
  // De vuelta en la app real: se vuelve a preguntar quién registra (el perfil de práctica no cuenta).
  await expect(page.locator('#dlgTitle')).toHaveText('¿Quién registra?');
  await expect(page.locator('#dlg_perfil option', { hasText: 'Dra. Ejemplo' })).toHaveCount(0);
  await page.locator('#dlg').getByRole('button', { name: 'Continuar' }).click();
  await expect(page.locator('#userChip')).toHaveText('Dra. Real');
  // El respaldo de práctica no se importa a los datos reales.
  await ajustes(page, 'Datos');
  await page.locator('#bkImp').setInputFiles(bkPath);
  await expect(page.locator('#msgTitle')).toHaveText('No se pudo importar');
  await expect(page.locator('#msgText')).toContainText('modo práctica');
});

test('aviso de versión nueva: aparece al volver a la pestaña si hay una publicada más nueva', async ({ page }) => {
  await page.clock.install();
  await openApp(page);
  await page.route('**/version.json', (r) => r.fulfill({ json: { version: '9.9.9', build: 'ffffffffffff' } }));
  await expect(page.locator('#updateBar')).toBeHidden();
  await page.clock.fastForward('06:00');
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.locator('#updateBar')).toBeVisible();
  await expect(page.locator('#updateText')).toContainText('9.9.9');
  await page.locator('#updateLater').click();
  await expect(page.locator('#updateBar')).toBeHidden();
});

test('registro de errores: un error inesperado queda registrado en Ajustes', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => setTimeout(() => Promise.reject(new Error('Falla de prueba'))));
  await ajustes(page, 'Este equipo');
  await expect(page.locator('#errCount')).toHaveText('1');
  await page.locator('#errCard summary').click();
  await expect(page.locator('#errText')).toContainText('Falla de prueba');
  await page.locator('#errClear').click();
  await expect(page.locator('#errCount')).toHaveText('0');
});

test('almacenamiento: si una escritura falla, se avisa y se guarda al reintentar', async ({ page }) => {
  await openApp(page);
  await fillPatient(page, { nombre: 'Paciente Sin Disco' });
  // Simula un disco lleno: las escrituras de IndexedDB fallan hasta que se «libera espacio».
  await page.evaluate(() => {
    const w = /** @type {any} */ (window);
    w.__fail = true;
    const orig = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...a) {
      if (w.__fail) throw new DOMException('Sin espacio', 'QuotaExceededError');
      return orig.apply(this, a);
    };
  });
  await page.locator('#bSave').click();
  await expect(page.locator('#saveBar')).toBeVisible();
  await expect(page.locator('#saveText')).toHaveText(/no se pudieron? guardar en este equipo/);
  // Se libera espacio y se reintenta: queda guardado y la barra desaparece.
  await page.evaluate(() => /** @type {any} */ (window.__fail = false));
  await page.locator('#saveRetry').click();
  await expect(page.locator('#saveBar')).toBeHidden();
  await page.reload();
  await tab(page, 'Pacientes');
  await expect(page.locator('#regList .prow', { hasText: 'Paciente Sin Disco' })).toHaveCount(1);
});
