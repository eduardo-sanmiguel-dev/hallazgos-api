# AGENTS.md — hallazgos-api

Reglas para cambiar código sin romper lo que no se ve a simple vista. Cómo
levantar, variables y despliegue: `README.md`.

## Qué es

API REST de ComportArte (HADA): seguridad industrial en plantas de México y
Colombia (hallazgos, EPP, extintores, Gemba Walk, CIAEL, ICS, HDS, catálogos,
dashboard). Su única cliente es [hallazgos-ui](../hallazgos-ui). **La API es la
autoridad de permisos**; la UI solo muestra u oculta acciones.

Vocabulario: _hallazgo_ = `evidence`, _planta_ = `manufacturingPlant`. Roles y
estados en `src/shared/constants`. Código en inglés, textos al usuario en
español.

## Stack: lo que cambia cómo se escribe el código

- **NestJS 12 en ESM**: los imports relativos llevan `.js`
  (`'./zones.service.js'`); no hay alias de rutas.
- **TypeScript con `strict: false`**, pero `noUnusedLocals`,
  `noUnusedParameters` y `verbatimModuleSyntax` (tipos con `import type`).
- **SWC compila sin revisar tipos**: los revisa `pnpm typecheck` (TS 7).
- **TypeORM 0.3 + PostgreSQL 18.6**, sin `synchronize`; las migraciones corren
  al arrancar.
- **pnpm 12**. oxlint (con tipos, `.oxlintrc.json`) marca como error las
  promesas sin `await`/`.catch` en `.ts`, `.js` y `.mjs`; corre en CI y en el
  pre-push. Formato con oxfmt (`.oxfmtrc.json`), que pasa los archivos a LF:
  en archivos CRLF, formatear solo los tocados y conservar su EOL.

## Dónde mirar

- Un módulo Nest por dominio en `src/<dominio>/`. **Ejemplo canónico: `src/zones/`**
  (y `zones.service.spec.ts` para pruebas).
- `src/evidences/` es el dominio con más reglas; `src/shared/` tiene
  middlewares, pipes, guards, errores y utilidades.
- `src/mail-worker.ts` y `src/mail-admin.ts` son procesos aparte de la API.

## Reglas que no se deben romper

1. **Usuario en sesión solo desde `RequestContextService`** (`user`, `userId`,
   `isAdmin`, `manufacturingPlantIds`). Los servicios son singleton: nunca
   guardar el usuario en una propiedad. Fuera de una petición HTTP (cron,
   mail-worker) no hay contexto y lanza error.
2. **Todo dato operativo y catálogo por planta se limita a las plantas del usuario.**
   Un `manufacturingPlantId` del cliente pasa por `UserPlantPipe` /
   `OptionalUserPlantPipe` o `requestContext.assertManufacturingPlant()`.
   `ZonesService`, `AreasService` y `ProcessesService` filtran listados y
   `findOne` por `requestContext.scopedPlantIds` (sin exponer `email`/
   `tokenVersion` en `createdBy`/`updatedBy`) y sus controladores incluyen las
   plantas ordenadas en la llave de `cachedCatalog`. Un registro de otra planta
   responde **404, no 403**.
3. **Permisos en controladores:** escrituras de catálogos y `GET /users/:id`
   llevan `@UseGuards(AdminGuard)` (`GET /users` sigue abierto a usuarios
   autenticados para selectores de responsables/supervisores). `EppsController`
   lleva `@UseGuards(EppAccessGuard)` a nivel de clase (protege lecturas,
   escrituras y descargas). Listar inactivos con
   `catalogIncludesInactive(query.includeInactive)` (403 a no administradores).
   Todo parámetro numérico de ruta o consulta (`:id`, `:mainTypeId`, etc.) usa
   `ParseIntPipe` en vez de `+id`.
4. **Errores: excepciones de Nest con mensaje en español para el usuario
   final.** El `code` de la respuesta (`ERROR_CODES`) es contrato con la UI; el
   texto puede cambiar. Para un caso que la UI deba distinguir:
   `apiError(mensaje, ERROR_CODES.x)`. Una violación única de Postgres
   (`'23505'`) se traduce a `ConflictException` (ver `zones.service.ts`).
5. **DTOs:** el `ValidationPipe` global usa `whitelist` y
   `forbidNonWhitelisted`: **una propiedad que no está en el DTO responde
   400**. Cada campo validado necesita etiqueta en
   `src/shared/errors/field-labels.ts` (su spec falla si falta).
6. **Orden con lista blanca:** `IsSortColumn(X_SORT_COLUMNS)` +
   `buildFindOrder`; nunca interpolar `orderBy` en SQL. Paginación con
   `findPaginated` → `{ data, count }`; `limit = -1` trae todo.
7. **`@Idempotent()` en todo endpoint que cree registros o mande correos.**
   Para cuerpos JSON se valida también el SHA-256 del payload (`payload_hash`):
   reutilizar la misma `Idempotency-Key` en la misma ruta con payload distinto
   responde **422** (`IDEMPOTENCY_KEY_MISMATCH`).
8. **Correo solo por el outbox:** `mailService.withOutbox(manager, ...)` dentro
   de la transacción; lo envía `mail-worker`. Fuera de `withOutbox`,
   `MailService` lanza error a propósito.
9. **Excel:** llenar una plantilla de `src/files/` → `xlsx-populate` (conserva
   formato). Reporte nuevo, imágenes o streaming → `exceljs`.
10. **Fechas: instantes en `timestamptz`, zona de la planta al mostrar.**
    Toda columna de fecha y hora es `timestamptz` (también las nuevas); se
    escribe `new Date()` o el `now()` de la base, nunca una hora "de pared".
    Cada planta tiene su zona IANA (`manufacturing_plant."timeZone"`; plantas
    del mismo país pueden tener zonas distintas). Para mostrar o calcular "el
    día" se usa esa zona: `formatDateTime`, `parseDayBoundary` y
    `src/shared/utils/timezone.ts`, nunca la zona del proceso. Leer la zona en
    memoria desde `requestContext.currentUserOrNull?.manufacturingPlants` antes
    de consultar PostgreSQL (p. ej. `DashboardService.plantTimeZone` y
    `buildCreatedAtRanges`), y preferir rangos `timestamptz` constantes
    indexables sobre subconsultas correlacionadas o `date_part(...)`.
11. **Archivos del usuario:** rutas con `safe-file-path`, imágenes con
    `image-upload` (si la petición falla, un interceptor global las borra).
12. **Migraciones:** SQL a mano, idempotente (`IF NOT EXISTS`), con `down` y un
    comentario del porqué. **Compatibles con el código anterior**: PM2 recarga
    dos instancias de una en una y la vieja atiende con el esquema nuevo. Nunca
    editar una migración desplegada.
13. Las listas de correos de `evidence-permissions.ts` son reglas de negocio y
    solo viven en la API; la UI recibe `evidencePermissions` ya calculado.

## Recetas

**Endpoint nuevo.** DTO (+ etiquetas) → servicio que filtra por planta →
controller con `AdminGuard` / `UserPlantPipe` / `@Idempotent()` según aplique →
pruebas. Si cambia la respuesta, actualizar `hallazgos-ui/app/_interfaces/`.

**Catálogo nuevo.** Copiar la forma de `src/zones/` → registrar en
`app.module.ts` → migración → si se activa/desactiva, agregarlo al mapa
`catalogs` de `catalog-lifecycle.service.ts`.

## Pruebas: obligatorias en cada cambio

- **Cobertura unitaria al 100 %** (`jest.config.js`): una línea sin probar
  rompe `pnpm test:cov`, el push y CI. Utilidades en `test/utils`:
  `createServiceTestingModule`, `mockProvider`, `buildUser`, `runAsUser`.
- Peculiaridades de SWC en cobertura:
  - un `export` que nadie importa aparece sin cubrir (quitar el `export`);
  - un parámetro tipado `Express.Multer.File` genera 3 ramas fantasma (usar
    `Express.Multer.File | undefined`);
  - para espiar `fs/promises`, espiar el import por defecto.
- `pnpm test:db`: AppModule contra `hallazgos_test` (el nombre debe terminar
  en `_test`), para SQL, migraciones, transacciones y carreras. Una sola app
  por archivo.
- En Windows, Git Bash no pasa `TZ` a Node: usar `cross-env TZ=...`.

## Antes de dar algo por terminado

```bash
pnpm typecheck && pnpm lint && pnpm test:cov
pnpm test:e2e      # si cambió un controller o la forma de una respuesta
pnpm test:db       # si cambió SQL, una migración o una transacción
```

## Cuidado

- **Un push a `main` despliega a producción.** No hacer commit ni push si no lo
  piden.
- No leer ni modificar `.env.*` reales. `MAIL_OUTBOX_KEY` nunca cambia
  (descifra los correos en cola).
- `data/hds/` y `public/static/images/evidences/` son datos reales.
- **Caché Redis** (`src/shared/cache`, `CACHE_REDIS_URL`): listados de
  catálogos (`cachedCatalog`, con `scope` de plantas cuando el catálogo está
  aislado por planta), gráficas `*-by-filters` del dashboard y sesiones de
  usuario (`rememberDirect` con 1 roundtrip `MGET` en `cache:sessions:user:<id>`
  e invalidación directa `DEL` por usuario; los cambios de `ManufacturingPlant`
  invalidan la generación global de `sessions`). Se invalida con cada escritura
  de TypeORM (excluyendo entidades que no afectan gráficas cacheadas, como
  `Comment` o EPP); una escritura con SQL crudo (`manager.query`) **no** lo
  invalida. Solo se cachea lo que no depende del usuario, o con lo que sí en la
  llave (`cacheScope()` del dashboard).
- **Pool de PostgreSQL (`src/config/db-pool.config.ts`):** incluye
  `statement_timeout` de 30 s por defecto (`DB_STATEMENT_TIMEOUT_MS`, `0` lo
  desactiva) para cortar consultas colgadas sin afectar reportes legítimos.
- **Trazas (OpenTelemetry → OpenObserve, solo producción):** HTTP, Express y
  SQL se trazan solos. Trabajo pesado dentro de Node (imágenes, PDF, Excel,
  correos, archivos) va en `traced()` de `src/shared/tracing` para que una
  petición lenta muestre dónde se fue el tiempo; subidas con
  `TracedFileInterceptor` en vez de `FileInterceptor`.
- Las skills de `.claude/skills` y `.agents/skills` son genéricas; este archivo
  manda sobre ellas.
