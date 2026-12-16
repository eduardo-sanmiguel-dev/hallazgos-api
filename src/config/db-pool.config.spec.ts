import { DB_POOL_DEFAULTS, dbPoolOptions } from './db-pool.config.js';

describe('dbPoolOptions', () => {
  it('sin variables: conexiones de larga vida (no las de 10 s de node-pg)', () => {
    expect(dbPoolOptions({})).toEqual({
      application_name: 'comportarte-api',
      max: 10,
      min: 2,
      idleTimeoutMillis: 300_000,
      connectionTimeoutMillis: 10_000,
      statement_timeout: 30_000,
      keepAlive: true,
    });
    expect(DB_POOL_DEFAULTS.idleTimeoutMillis).toBeGreaterThan(10_000);
  });

  it('se ajusta con DB_POOL_MAX, DB_POOL_MIN, DB_POOL_IDLE_MS y DB_STATEMENT_TIMEOUT_MS', () => {
    expect(
      dbPoolOptions({
        DB_POOL_MAX: '6',
        DB_POOL_MIN: '1',
        DB_POOL_IDLE_MS: '60000',
        DB_STATEMENT_TIMEOUT_MS: '45000',
      }),
    ).toMatchObject({
      max: 6,
      min: 1,
      idleTimeoutMillis: 60_000,
      statement_timeout: 45_000,
    });
  });

  it('valores no válidos usan los de por defecto', () => {
    expect(
      dbPoolOptions({
        DB_POOL_MAX: 'diez',
        DB_POOL_MIN: '-1',
        DB_POOL_IDLE_MS: '1.5',
        DB_STATEMENT_TIMEOUT_MS: '-5',
      }),
    ).toMatchObject({
      max: DB_POOL_DEFAULTS.max,
      min: DB_POOL_DEFAULTS.min,
      idleTimeoutMillis: DB_POOL_DEFAULTS.idleTimeoutMillis,
      statement_timeout: DB_POOL_DEFAULTS.statementTimeoutMs,
    });
  });

  it('el mínimo nunca supera al máximo y el máximo es al menos 1', () => {
    expect(dbPoolOptions({ DB_POOL_MAX: '1', DB_POOL_MIN: '5' })).toMatchObject(
      { max: 1, min: 1 },
    );
    expect(dbPoolOptions({ DB_POOL_MAX: '0' })).toMatchObject({ max: 1 });
  });

  it('DB_POOL_IDLE_MS=0 y DB_STATEMENT_TIMEOUT_MS=0 desactivan los límites', () => {
    expect(
      dbPoolOptions({ DB_POOL_IDLE_MS: '0', DB_STATEMENT_TIMEOUT_MS: '0' }),
    ).toMatchObject({ idleTimeoutMillis: 0, statement_timeout: 0 });
  });
});
