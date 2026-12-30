# Despliegue en servidor local del Hospital

Guía práctica para Informática del Hospital Hanga Roa (SSMO) para ejecutar **Rondas HHR** dentro de la red institucional, sin depender de Netlify ni de nube extranjera.

## 1. Requisitos

- Servidor Linux con **Node.js ≥ 20** (0 dependencias externas en producción: el servidor usa solo módulos estándar de Node y sirve la carpeta `dist/` generada con `npm run build` o descargada desde Releases).
- **Un solo proceso Node** (no usar modo *cluster*): `scripts/fs-blob-store.mjs` serializa escrituras por clave en memoria. Para los equipos del hospital un proceso sobra.
- **Proxy inverso con HTTPS** (Nginx o Caddy con certificado TLS interno): los navegadores exigen HTTPS para WebCrypto (`crypto.subtle`) y Service Worker fuera de `localhost`.
- Dos directorios persistentes:
  - `DATA_DIR` (p. ej. `/var/lib/hhr-rondas`): datos cifrados de sincronización y cuentas.
  - `BACKUP_DIR` (p. ej. `/var/backups/hhr-rondas`, idealmente otro disco o NAS): respaldos diarios.

## 2. Instalación rápida en un solo comando (recomendado)

```bash
sudo useradd --system --no-create-home --shell /usr/sbin/nologin rondas-hhr
sudo node /opt/rondas-hhr/scripts/init-onprem.mjs \
  --env /etc/rondas-hhr.env \
  --data-dir /var/lib/hhr-rondas \
  --backup-dir /var/backups/hhr-rondas
sudo chown -R rondas-hhr:rondas-hhr /var/lib/hhr-rondas /var/backups/hhr-rondas
sudo chown root:rondas-hhr /etc/rondas-hhr.env
```

El asistente `scripts/init-onprem.mjs` (sin contraseña de equipo en el navegador ni en papel):
1. Crea `DATA_DIR` y `BACKUP_DIR`.
2. Genera la llave de cifrado en reposo (`TEAM_ENC_KEY`) y los secretos del servidor (`ACCOUNTS_SERVER_SECRET`, `TOTP_ENC_KEY`, `SYNC_TOKEN_SHA256`), todos distintos entre sí.
3. Escribe `/etc/rondas-hhr.env` con permisos `640` (usa `--force` si deseas sobrescribir uno existente) y deja `REQUIRE_2FA=off` por defecto.
4. Ejecuta la verificación de conformidad de almacenamiento (`--check-store`).
5. Al abrir la URL del hospital por primera vez, el navegador muestra la pantalla única **«Crear primer administrador»** (RUT, nombre y clave personal). Una vez creado, la pantalla se cierra permanentemente y el sitio pide **RUT y clave** *(opcionalmente TI también puede pre-crearlo por consola con `--admin-rut` y `--admin-nombre`)*.

### Configuración manual equivalente

Si prefieres revisar o editar `/etc/rondas-hhr.env` (`chown root:rondas-hhr`, `chmod 640`), las variables son:

```env
HOST=127.0.0.1
PORT=8080
DATA_DIR=/var/lib/hhr-rondas
BACKUP_DIR=/var/backups/hhr-rondas

# Clave AES-256 en base64 (cifrado en reposo de DATA_DIR/BACKUP_DIR y recuperación de admin)
TEAM_ENC_KEY=<base64_de_32_bytes_aleatorios>

# Secretos del servidor obligatorios y distintos entre sí (si faltan, /api/cuentas responde 503)
SYNC_TOKEN_SHA256=<64_hex_aleatorios_0>
ACCOUNTS_SERVER_SECRET=<64_hex_aleatorios_1>
TOTP_ENC_KEY=<64_hex_aleatorios_2>

# Política de 2FA (Google Authenticator):
#   off   -> opcional (por defecto en servidor local; quien lo active igual lo usa al entrar)
#   admin -> obligatorio solo para administradores
#   all   -> obligatorio para todos
REQUIRE_2FA=off
```

Para comprobar el almacenamiento en cualquier momento:

```bash
sudo -u rondas-hhr DATA_DIR=/var/lib/hhr-rondas node /opt/rondas-hhr/scripts/server-onprem.mjs --check-store
```

## 3. Servicio `systemd`

Crea `/etc/systemd/system/rondas-hhr.service`:

```ini
[Unit]
Description=Rondas HHR (servidor local cifrado)
After=network.target

[Service]
Type=simple
User=rondas-hhr
Group=rondas-hhr
WorkingDirectory=/opt/rondas-hhr
EnvironmentFile=/etc/rondas-hhr.env
ExecStart=/usr/bin/node /opt/rondas-hhr/scripts/server-onprem.mjs
Restart=always
RestartSec=3
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ReadWritePaths=/var/lib/hhr-rondas

[Install]
WantedBy=multi-user.target
```

Activa y comprueba salud:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now rondas-hhr
curl -s http://127.0.0.1:8080/health
```

## 4. Proxy inverso HTTPS

### Nginx (ejemplo)

```nginx
server {
    listen 443 ssl http2;
    server_name rondas.hospitalhangaroa.local;

    ssl_certificate     /etc/ssl/certs/rondas-hhr.crt;
    ssl_certificate_key /etc/ssl/private/rondas-hhr.key;
    ssl_protocols       TLSv1.2 TLSv1.3;

    add_header Strict-Transport-Security "max-age=31536000" always;
    client_max_body_size 6m;

    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
    }
}
```

### Caddy (alternativa simple)

```caddy
rondas.hospitalhangaroa.local {
    tls /etc/ssl/certs/rondas-hhr.crt /etc/ssl/private/rondas-hhr.key
    header Strict-Transport-Security "max-age=31536000"
    reverse_proxy 127.0.0.1:8080
}
```

> `scripts/server-onprem.mjs` ya envía las cabeceras de seguridad (`Content-Security-Policy` desde `dist/_headers`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy`) y `Cache-Control: no-cache` para `index.html` y `sw.js`.

## 5. Respaldo diario automático y recuperación

Programa un respaldo diario en `cron` (p. ej. 03:30) cargando `/etc/rondas-hhr.env`:

```cron
30 3 * * * rondas-hhr /bin/sh -c '. /etc/rondas-hhr.env && /usr/bin/node /opt/rondas-hhr/scripts/backup-onprem.mjs >> /var/log/rondas-hhr-backup.log 2>&1'
```

### Listar y restaurar un respaldo en disco local

```bash
set -a && . /etc/rondas-hhr.env && set +a
node /opt/rondas-hhr/scripts/restore-backup.mjs --list
node /opt/rondas-hhr/scripts/restore-backup.mjs 2026-12-30 --dry-run
node /opt/rondas-hhr/scripts/restore-backup.mjs 2026-12-30
```

### Recuperar acceso de administrador en disco local

```bash
set -a && . /etc/rondas-hhr.env && set +a
node /opt/rondas-hhr/scripts/recover-admin.mjs 31.234.565-K
```
