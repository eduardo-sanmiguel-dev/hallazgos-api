import type { CacheService } from './cache.service.js';

/**
 * Listado de un catálogo desde el caché compartido. Si el catálogo se filtra
 * por plantas del usuario (p. ej. zonas, áreas, procesos), el llamador pasa
 * `scope` (plantas ordenadas) para aislar la llave. `includeInactive` solo es
 * para administradores y el servicio lo valida en cada petición, así que nunca
 * se cachea.
 */
export const cachedCatalog = <Load extends () => unknown>(
  cache: CacheService,
  catalog: string,
  query: { includeInactive?: unknown },
  // Algunos servicios devuelven una lista o una página según la consulta.
  load: Load,
  scope?: unknown,
): Promise<Awaited<ReturnType<Load>>> => {
  type Result = Awaited<ReturnType<Load>>;
  const run = async (): Promise<Result> => (await load()) as Result;
  const key = scope === undefined ? [catalog, query] : [catalog, query, scope];
  return query.includeInactive === undefined
    ? cache.remember<Result>('catalogs', key, run)
    : run();
};
