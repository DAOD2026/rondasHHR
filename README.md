# Rondas HHR · Registro de Atenciones Oftalmológicas

Aplicación web para registrar las **rondas y operativos de oftalmología del Hospital Hanga Roa**. Funciona **sin conexión** en computador o celular (un solo archivo HTML) y se sincroniza entre varios boxes a través de un **servidor local del hospital** con **cifrado de extremo a extremo**: ni el servidor ni los respaldos en disco pueden leer datos clínicos en claro.

## Propósito del proyecto

- Permitir el trabajo simultáneo en rondas y operativos (admisión preingresa, enfermería/TENS registra mediciones y el médico completa diagnóstico, procedimientos y plan) incluso si se corta internet o la red.
- Generar de forma inmediata la **Hoja de Atención Oftalmológica en PDF** (con anexos), la **nota clínica lista para pegar en Eloísa**, **Constancia GES**, **IPD**, **Receta para lentes**, **estadísticas en Excel** y **exportaciones seudonimizadas**.
- Operar **100% dentro de la infraestructura local del hospital** (sin depender de nube extranjera ni de Netlify), cumpliendo con resguardo de datos clínicos (cifrado local en el navegador, cifrado de extremo a extremo en servidor, bitácora de accesos y cuentas nominales).

---

## Cómo correrlo a nivel local (servidor del hospital)

El servidor local está en `scripts/server-onprem.mjs` y usa **solo módulos estándar de Node.js ≥ 20** (no requiere instalar paquetes externos en producción ni base de datos externa: guarda los bloques cifrados en disco mediante `scripts/fs-blob-store.mjs`).

### 1. Qué necesitas

- Un servidor Linux con **Node.js ≥ 20** (en un solo proceso, sin modo *cluster*).
- **Proxy inverso con HTTPS** (Nginx o Caddy con certificado TLS interno): los navegadores exigen HTTPS para WebCrypto y modo offline fuera de `localhost`.
- Dos directorios persistentes: `DATA_DIR` (datos cifrados) y `BACKUP_DIR` (respaldos diarios, idealmente en otro disco o NAS).

### 2. Instalación rápida en un solo comando (sin contraseña de equipo)

Genera todos los secretos, crea las carpetas, escribe `/etc/rondas-hhr.env` con permisos `640` y verifica el almacenamiento en un solo paso:

```bash
sudo node scripts/init-onprem.mjs \
  --env /etc/rondas-hhr.env \
  --data-dir /var/lib/hhr-rondas \
  --backup-dir /var/backups/hhr-rondas
```

*(Opcional: si TI prefiere pre-crear el primer administrador desde consola, puede agregar `--admin-rut` y `--admin-nombre`. Si no los pasa, el primer administrador se crea directamente desde el navegador al abrir la app por primera vez.)*

Nadie vuelve a ver ni copiar contraseñas de equipo: el asistente deja listas estas variables en `/etc/rondas-hhr.env`:

| Variable | Obligatoria | Descripción |
|---|---|---|
| `HOST` | No | Interfaz de escucha (por defecto `127.0.0.1`, detrás de Nginx/Caddy). |
| `PORT` | No | Puerto TCP (por defecto `8080`). |
| `DATA_DIR` | Sí | Directorio donde se guardan los bloques cifrados (ej. `/var/lib/hhr-rondas`). |
| `BACKUP_DIR` | Sí (para respaldo) | Directorio separado para respaldos diarios (ej. `/var/backups/hhr-rondas`). |
| `TEAM_ENC_KEY` | Sí | Clave AES-256 en base64 para cifrado en reposo y recuperación local (`scripts/recover-admin.mjs`). |
| `SYNC_TOKEN_SHA256` | Sí | Secreto interno hexadecimal de 64 caracteres generado automáticamente por `init-onprem.mjs`. |
| `ACCOUNTS_SERVER_SECRET` | Sí (para cuentas) | 64 caracteres hexadecimales aleatorios, distinto de `SYNC_TOKEN_SHA256`. |
| `TOTP_ENC_KEY` | Sí (para cuentas) | 64 caracteres hexadecimales aleatorios, distinto de los anteriores. |
| `REQUIRE_2FA` | No | Política de Google Authenticator: `off` (**por defecto en servidor local: opcional**), `admin` (solo administradores) o `all` (todos). |

> Si falta `ACCOUNTS_SERVER_SECRET` o `TOTP_ENC_KEY`, o si coinciden entre sí o con `SYNC_TOKEN_SHA256`, el servidor responde `503` en cuentas por seguridad.

### 3. Puesta en marcha paso a paso

1. **Construye `dist/`** (una sola vez por versión, o descárgalo desde GitHub Releases):
   ```bash
   npm ci && npm run build
   ```
2. **Inicializa secretos, carpetas y primer administrador** con `scripts/init-onprem.mjs`.
3. **Inicia el servidor** (en producción, mediante `systemd`; ver [docs/DESPLIEGUE_LOCAL.md](docs/DESPLIEGUE_LOCAL.md)):
   ```bash
   set -a && . /etc/rondas-hhr.env && set +a
   node scripts/server-onprem.mjs
   ```
4. **Comprueba salud del servicio:**
   ```bash
   curl -s http://127.0.0.1:8080/health
   ```
5. **Primer ingreso desde un PC del hospital:**
   - Abre la URL HTTPS interna del hospital (ej. `https://rondas.hospitalhangaroa.local`).
   - La primera vez aparecerá la pantalla **«Crear primer administrador»**: ingresa tu RUT, nombre completo y clave personal para entrar directo como administrador (una vez creada, esa pantalla se desactiva automáticamente y la URL pide **RUT y clave**).
   - En **Ajustes → Administración → Usuarios**, el administrador crea las cuentas del resto del equipo. **Clave inicial de cada nuevo usuario:** su **RUT sin dígito verificador ni puntos** (vence en 12 horas y al primer ingreso obliga a crear una clave personal).
6. **Respaldo diario automático (`cron`):**
   ```bash
   DATA_DIR=/var/lib/hhr-rondas BACKUP_DIR=/var/backups/hhr-rondas node scripts/backup-onprem.mjs
   ```

La guía completa para Informática (plantilla `systemd`, Nginx, Caddy, restauración de respaldos y recuperación de administrador en disco local) está en **[docs/DESPLIEGUE_LOCAL.md](docs/DESPLIEGUE_LOCAL.md)**.

---

## Uso rápido en un solo PC (sin servidor)

Si solo necesitas probar o usar la app en un equipo aislado, abre **`dist/Hoja_Atencion_Oftalmologica.html`** con doble clic en Chrome, Edge o Safari. Los datos quedan cifrados en el navegador; descarga respaldos desde **Ajustes → Descargar respaldo** al final de la jornada.

---

## Uso clínico en terreno

| Pestaña | Para qué sirve |
|---|---|
| **Ingreso** | Preingreso de pacientes y lista del día (*Por atender* / *Atendido*) para trabajar en paralelo. |
| **Atención** | Formulario clínico con autoguardado, historial previo del paciente, validación bloqueante de RUT, alertas de edad/PIO y aviso de duplicado en el mismo día. |
| **Pacientes** | Ficha maestra por paciente (ID determinista por RUT válido; ID aleatorio para pacientes sin RUT para evitar mezclar homónimos) y detección de posibles duplicados con confirmación explícita antes de unir. |
| **Reportes** | Indicadores por operativo y fechas + exportación a Excel, ZIP de PDFs y datos seudonimizados. |
| **Ajustes** (logo del hospital) | Mi sesión (cambio de clave, 2FA opcional, bloqueo automático por inactividad), PDF/nota, modo práctica, operativos, procedimientos, respaldos, usuarios y registro de accesos. |

- **Formularios del paciente (botón circular inferior derecho):** Constancia GES (7 patologías oftalmológicas oficiales, ver [docs/CONSTANCIA_GES.md](docs/CONSTANCIA_GES.md)), IPD y Receta para lentes ([docs/RECETA_LENTES.md](docs/RECETA_LENTES.md)), con autoguardado y hora de Rapa Nui.
- **Adjuntos:** imágenes, PDF o Word por atención (viajan cifrados) y opción de descargar el PDF **«Con anexos»**.
- **Seguridad en el equipo:** los datos locales en IndexedDB y `localStorage` se cifran siempre desde el primer uso. Con PIN o con cuentas activas, los datos quedan criptográficamente bloqueados hasta ingresar la credencial.

### Exportaciones

| Exportación | Archivo | Contenido |
|---|---|---|
| PDF por paciente | `Oftalmo_AAAA-MM-DD_RUT_Nombre.pdf` | Hoja oficial rellena (con hoja complementaria si un texto excede el recuadro) y pie con ID de atención. |
| PDF en lote | `pdf_oftalmo_<filtro>.zip` | Un PDF por atención del filtro. |
| Estadística | `estadistica_oftalmo_<filtro>.xlsx` | Hojas *Resumen*, *Atenciones*, *Prestaciones*, *Por día* y *Edad y sexo*. |
| Seudonimizado | `.xlsx` o `.json` | Sin identificadores directos (`P-XXXXXXXX`). Ver [docs/ANONIMIZACION.md](docs/ANONIMIZACION.md). |
| Correspondencia | `CONFIDENCIAL_correspondencia_….xlsx` | Código ↔ nombre y RUT (**no se comparte**). |

---

## Desarrollo

Requiere Node.js ≥ 20.

```bash
npm install
npm run check   # lint, formato, tipos (tsc), pruebas con cobertura y build
```

Para probar en desarrollo local con servidor en memoria:

```bash
SYNC_TOKEN_SHA256=<64_hex> ACCOUNTS_SERVER_SECRET=<64_hex> TOTP_ENC_KEY=<64_hex> npm run dev
```

### Estructura principal

```
src/
  config/       catálogos y claves de almacenamiento
  core/         lógica pura de dominio (sin DOM): RUT, pacientes, validaciones, FHIR, PDF, respaldo
  app/          reglas puras de acciones clínicas
  storage/      IndexedDB, localStorage, cifrado local siempre activo (pcVault + deviceKey)
  sync/         cifrado E2EE, protocolo de sincronización, cuentas y sesiones
  specialties/  definición de oftalmología (plantillas, diagnósticos, notas, reportes)
  ui/           vistas y controladores
scripts/
  init-onprem.mjs     asistente de instalación local (secretos, .env, carpetas y chequeo)
  server-onprem.mjs   servidor local del hospital (estático + /api/sync + /api/cuentas + /health)
  fs-blob-store.mjs   almacenamiento atómico en disco (DATA_DIR)
  backup-onprem.mjs   respaldo diario en disco (cron / systemd)
  restore-backup.mjs  restauración de respaldos desde disco local
  recover-admin.mjs   recuperación de administrador en disco local
  build.mjs           empaquetado de dist/
docs/           DESPLIEGUE_LOCAL.md, OPERACION.md, ARQUITECTURA.md, MODELO_DATOS.md, SINCRONIZACION.md
```

Más detalle en [docs/DESPLIEGUE_LOCAL.md](docs/DESPLIEGUE_LOCAL.md), [docs/OPERACION.md](docs/OPERACION.md), [docs/ARQUITECTURA.md](docs/ARQUITECTURA.md), [docs/MODELO_DATOS.md](docs/MODELO_DATOS.md) y [docs/RENDIMIENTO.md](docs/RENDIMIENTO.md).
