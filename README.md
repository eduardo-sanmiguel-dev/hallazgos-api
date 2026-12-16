# ComportArte API

API de ComportArte (HADA): hallazgos de seguridad, EPP, inspección de extintores,
Gemba Walk, CIAEL, colaboradores, catálogos y dashboards. La consume
[hallazgos-ui](../hallazgos-ui) y es la autoridad de autenticación y permisos.

- **NestJS 12** sobre Node, en ESM y TypeScript.
- **PostgreSQL 18.6** con TypeORM; las migraciones corren al arrancar.
- **Redis + BullMQ** para la cola de correos (outbox transaccional).
- **OpenObserve** para logs y trazas, solo en producción.
- **PM2 en cluster** en producción, más un worker de correo aparte.

## Requisitos

- Node 24 o superior (CI usa 24; producción, 26) y **pnpm 12.16.1** (`packageManager`).
- PostgreSQL local con una base de desarrollo.
- Redis, solo si se van a enviar correos en local.
- Docker Desktop en modo Linux para el hook de `git push` (ver [Validaciones antes del push](#validaciones-antes-del-push)).

## Puesta en marcha

```bash
pnpm install --frozen-lockfile
cp .env.example .env.development   # completar los valores
pnpm start:dev                     # http://localhost:4000/api/v1
```

- Las migraciones pendientes se aplican solas al arrancar (`migrationsRun`).
- `GET /api/v1/health` es público y sirve para comprobar que la API responde.
- Con `E2E_EMAIL` y `E2E_PASSWORD` definidas, al arrancar en desarrollo se crea
  el usuario que usan las pruebas e2e de la UI.
- Abrir la UI en `http://localhost:3000`: `127.0.0.1:3000` es otro origen y
  CORS lo rechaza (ver `WHITE_LIST_DOMAINS`).

## Variables de entorno

Se leen de `.env.<NODE_ENV>` (`.env.development`, `.env.production`) y se
validan con Joi al arrancar: si falta una obligatoria, la API no inicia.
`.env.example` trae todas con valores de ejemplo.

| Variable                                                      | Oblig.   | Para qué                                                                                                    |
| ------------------------------------------------------------- | -------- | ----------------------------------------------------------------------------------------------------------- |
| `NODE_ENV`                                                    | Sí       | La fijan los scripts (`start:dev`, `start`, PM2).                                                           |
| `PORT`                                                        | Sí       | Puerto HTTP (4000).                                                                                         |
| `WHITE_LIST_DOMAINS`                                          | Sí       | Se valida al arrancar, pero hoy no se usa: CORS y el anti-CSRF solo permiten `FRONTEND_URL`.                |
| `FRONTEND_URL`                                                | Sí       | URL pública de la UI: único origen de CORS y del anti-CSRF; enlaces de los correos.                         |
| `JWT_SECRET_KEY`                                              | Sí       | Firma de los tokens de sesión.                                                                              |
| `DB_HOST`, `DB_PORT`, `DB_USERNAME`, `DB_PASSWORD`, `DB_NAME` | Sí       | PostgreSQL.                                                                                                 |
| `DB_POOL_MAX` / `DB_POOL_MIN` / `DB_POOL_IDLE_MS`             | No       | Pool de conexiones: 10 / 2 / 300000 ms.                                                                     |
| `DB_STATEMENT_TIMEOUT_MS`                                     | No       | Límite por sentencia SQL en PostgreSQL (30000 ms por defecto; `0` lo desactiva).                            |
| `MAIL_HOST`, `MAIL_USER`, `MAIL_PASSWORD`                     | Sí       | SMTP.                                                                                                       |
| `MAIL_PORT`                                                   | No       | Puerto SMTP (587).                                                                                          |
| `MAIL_OUTBOX_KEY`                                             | En prod. | Cifra los correos guardados; mínimo 32 caracteres y **no debe cambiar**.                                    |
| `MAIL_REDIS_URL`                                              | No       | Redis de la cola de correos.                                                                                |
| `CACHE_REDIS_URL`                                             | No       | Redis del caché (catálogos y dashboard); sin él no hay caché.                                               |
| `MAIL_OUTBOX_DIR`                                             | No       | Carpeta de los adjuntos de los correos en cola.                                                             |
| `OBSERVE_ENDPOINT`, `OBSERVE_AUTH_HEADER`, `OBSERVE_STREAM`   | No       | Logs y trazas a OpenObserve; solo con `NODE_ENV=production`.                                                |
| `HDS_DIR`                                                     | No       | Carpeta de las hojas de datos de seguridad en PDF (`data/hds`, fuera del repo).                             |
| `IMAGE_VARIANTS_DIR`                                          | No       | Carpeta de las variantes AVIF/WebP de las fotos (`data/image-variants`, fuera del repo).                    |
| `UI_VERSION_FILE` / `API_VERSION_FILE`                        | No       | Rutas de las versiones publicadas (ver [Versión de despliegue](#versión-de-despliegue-y-recarga-de-la-ui)). |
| `E2E_EMAIL`, `E2E_PASSWORD`                                   | No       | Usuario de pruebas e2e de la UI; solo desarrollo.                                                           |

## Cómo está armada

- **Prefijo** `/api/v1` para todas las rutas, salvo los archivos estáticos.
- **Middlewares, en orden:** contexto de la petición → origen (anti-CSRF) → JWT.
  El JWT llega en la cookie HttpOnly `token` (`SameSite=Strict`) o en
  `Authorization: Bearer`.
- **Anti-CSRF:** la cookie es `SameSite=Strict` (el navegador no la manda en
  nada que empiece en otro sitio, ni al seguir un enlace) y `OriginMiddleware`
  rechaza con 403 (`FORBIDDEN_ORIGIN`) las escrituras cuyo `Origin` no sea
  `FRONTEND_URL`, las que `Sec-Fetch-Site` marca de otro origen aunque no
  traigan `Origin`, y que otro sitio use el API como recurso (solo puede
  navegar a él). Sin `Origin` ni `Sec-Fetch-Site` (curl, scripts, monitoreo)
  se aceptan. Reemplaza a la antigua cabecera `x-app-key`, cuya clave iba en
  el JavaScript del UI.
- **Usuario en sesión:** se carga con **una sola consulta** (sus plantas activas
  son sus permisos) y vive en `RequestContextService`. Los servicios leen de ahí;
  nunca guardan el usuario en propiedades.
- **Permisos por planta:** cada consulta se limita a las plantas del usuario. Un
  registro de otra planta responde 404, como si no existiera.
- **Idempotencia:** las acciones marcadas con `@Idempotent()` aceptan la cabecera
  `Idempotency-Key`; un reintento con la misma clave devuelve la respuesta
  original en lugar de duplicar el registro, y reutilizar la clave con otra ruta
  o un payload JSON distinto responde 422 (`IDEMPOTENCY_KEY_MISMATCH`).
- **Correos:** se guardan cifrados en la misma transacción que el cambio (outbox)
  y los envía `mail-worker` mediante BullMQ. Si falla el correo, el cambio no se
  pierde ni se duplica. Una foto que falte en disco no bloquea el correo.
- **Excel (dos librerías a propósito):** `xlsx-populate` para **llenar
  plantillas** (`src/files/*.xlsx`: CIAEL, EPP, extintores), porque solo
  edita las celdas y conserva logos, dibujos y celdas combinadas; `exceljs`
  para **reportes nuevos, imágenes y streaming** (exportación de hallazgos,
  firmas de EPP), que `xlsx-populate` no soporta. No mezclar: llenar una
  plantilla oficial con `exceljs` la reescribe completa y puede perder formato.
- **Imágenes de evidencias:** `/static/images/evidences/*` exige sesión y planta.
  Al navegador que acepta AVIF o WebP (cabecera `Accept`) se le entrega una
  variante en ese formato, guardada en `data/image-variants/`
  (`IMAGE_VARIANTS_DIR`); el original JPG/PNG no cambia y es el que usan los
  correos y los PDF. Convertir tarda ~0.8 s por foto, así que nunca se espera:
  la API convierte a AVIF en segundo plano cada foto recién guardada y, si se
  pide una variante que aún no existe, entrega el original y la genera para la
  siguiente vista. Las fotos anteriores se convierten con
  `nice -n 19 pnpm variants:backfill` (después de `pnpm build`; se puede
  interrumpir y repetir).
- **Hojas de datos de seguridad (HDS):** los PDF viven en `data/hds/`
  (`HDS_DIR`), fuera del repositorio; la tabla `safety_data_files` es el
  catálogo. Los administradores las suben, reemplazan y eliminan desde la UI
  (PDF real, hasta 30 MB; en el servidor nginx permite 31 MB solo en esa ruta).
  La descarga exige sesión y que la HDS esté en el catálogo.
- **Pool de PostgreSQL:** conexiones de larga vida (`config/db-pool.config.ts`),
  identificadas como `comportarte-api` en `pg_stat_activity`, con
  `statement_timeout` de 30 s por defecto (`DB_STATEMENT_TIMEOUT_MS`).

Estructura: un módulo de Nest por dominio en `src/<módulo>/`
(controller, service, `entities/`, `dto/` y sus `*.spec.ts`). Lo compartido está
en `src/shared/` y la configuración en `src/config/`.

## Base de datos

```bash
pnpm migration:run      # aplicar migraciones (desarrollo)
pnpm migration:revert   # revertir la última
```

En producción las migraciones se aplican al arrancar; existen `migration:run:prod`
y `migration:revert:prod` para casos manuales.

## Pruebas

```bash
pnpm test          # unitarias (Jest, dependencias simuladas)
pnpm test:cov      # unitarias con cobertura
pnpm test:e2e      # contratos HTTP con servicios simulados
pnpm test:db       # e2e contra PostgreSQL real (base aislada *_test)
pnpm typecheck     # TypeScript 7; typecheck:ts6 con TypeScript 6
pnpm lint
```

`test:db` crea y recrea la base `hallazgos_test` en el servidor de desarrollo con
las credenciales de `.env.development`. Detalles en `test/db/README.md`.

### Validaciones antes del push

Con Docker Desktop iniciado en modo Linux, `git push` ejecuta en contenedores
Node 24 y la versión de pnpm fijada en `packageManager`. Instala dependencias
con `--frozen-lockfile` y corre los mismos comandos compartidos con Actions:
TypeScript, unitarias con cobertura y sus umbrales, HTTP, pruebas de PostgreSQL,
compilación y pruebas del worker de correo con Redis y SMTP controlado.
Cualquier fallo bloquea el push, incluido Docker apagado.

El hook prueba una copia del commit de cada referencia enviada, no los cambios
sin commit. Los nuevos scripts y archivos de CI deben incluirse en el commit.
Para revisar el directorio de trabajo antes de crear ese commit:

```bash
pnpm ci:local
```

Para revisar un commit específico: `pnpm ci:local <SHA-completo>`.
La primera ejecución descarga imágenes y dependencias y tarda más.
PostgreSQL 18.6 y Redis 7.4 son desechables, sin puertos publicados, archivos
`.env` ni acceso a los datos locales. Al terminar se eliminan sus contenedores
y volúmenes. Husky se instala con `pnpm install`; `HUSKY=0` y `--no-verify`
permiten omitir hooks, por lo que los controles de Actions siguen siendo necesarios.

La versión de PostgreSQL de `compose.ci.yaml` y `.github/workflows/deploy.yml`
debe actualizarse junto con producción; ambas fijan `postgres:18.6`.

## Despliegue

El único camino a producción es **GitHub Actions**: cada push a `main` corre
typecheck, unitarias, HTTP y base de datos; si todo pasa, entra por SSH al VPS y
ejecuta `~/scripts/hallazgos-api.sh`. Ese script sincroniza `main`, instala,
compila, recarga PM2 y comprueba `/api/v1/health`.

En PM2 (`ecosystem.config.js`, namespace `comportarte`):

- `api-comp`: la API, 2 instancias en cluster.
- `mail-worker`: el envío de correos, 1 instancia.

```bash
pnpm mail:status   # estado de la cola de correos en producción
pnpm mail:admin <health|report|resume|retry|cancel> …   # ver src/mail-admin.ts
```

Una cuenta pausada por buzón lleno (`sender_quota`) no necesita `resume`: cada
15 min `mail-worker` la reanuda a prueba con un solo correo. Si el buzón sigue
lleno, se pausa otra vez sin alertar de nuevo (`mail_account_probe_failed`); si
el correo sale, libera los demás y registra `mail_account_resumed`. Las pausas
por autenticación sí esperan un `resume` manual.

Estas pruebas reproducen las validaciones previas al deploy. El paso SSH y el
script del VPS solo corren en Actions: conexión, secretos, espacio en disco,
configuración y servicios de producción todavía pueden causar un fallo allí.

## Observabilidad

En producción, con `OBSERVE_*` configuradas, los logs van al stream
`api_comportarte` y las trazas (HTTP y consultas a PostgreSQL) a OpenObserve vía
OpenTelemetry (`src/instrumentation.ts`, cargado con `--import`). Las trazas
enlazan con las sesiones de RUM de la UI. En desarrollo no se envía nada.

## Versión de despliegue y recarga de la UI

`pnpm build` compila la API y, si termina correctamente, crea un UUID en
`dist/deployment-version.json`. En producción, el servicio de despliegues
lee ese ID una vez al arrancar y lo anuncia en el WebSocket con el evento
`api-version`, junto con la versión publicada de UI. Un reinicio de PM2
conserva el ID; un build nuevo obtiene otro incluso para el mismo commit.
El proceso anterior conserva su ID mientras se compila su reemplazo.

La ruta predeterminada usa el directorio de trabajo del proceso PM2.
`API_VERSION_FILE` permite sobrescribir la ruta para pruebas o una instalación
distinta. En desarrollo no se anuncia una versión de API salvo que se indique
esa ruta. El ID se genera en el VPS, sin nuevos secretos de GitHub Actions.

Desplegar primero esta API y después la UI que reconoce `api-version`.
Las UIs anteriores siguen recibiendo los avisos `ui-version` habituales.
