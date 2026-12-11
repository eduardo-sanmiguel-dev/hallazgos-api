/**
 * Migración TimestamptzEverywhere contra la base de pruebas. Cada caso corre
 * en una transacción que se revierte: las tablas de prueba ("probe_*") se
 * crean con columnas `timestamp` (como en producción antes de migrar) y la
 * migración, idempotente, solo convierte las que siguen sin zona.
 */
import { type DataSource, type QueryRunner } from 'typeorm';

import { TimestamptzEverywhere1794400000000 } from '../../src/migrations/1794400000000-timestamptz-everywhere.js';
import { createTestDataSource } from './test-database.js';

describe('Migración: todas las fechas a timestamptz y zona por planta', () => {
  let dataSource: DataSource;
  let queryRunner: QueryRunner;
  const migration = new TimestamptzEverywhere1794400000000();

  beforeAll(async () => {
    dataSource = createTestDataSource();
    await dataSource.initialize();
  });

  afterAll(() => dataSource.destroy());

  beforeEach(async () => {
    queryRunner = dataSource.createQueryRunner();
    await queryRunner.connect();
    await queryRunner.startTransaction();
    // Plantas de prueba: una en México, una en Bogotá.
    await queryRunner.query(
      `INSERT INTO manufacturing_plant (id, name, link, lat, lng, "timeZone") VALUES
        (90001, 'Probe MX', 'probe-mx', 90001, 90001, 'America/Mexico_City'),
        (90002, 'Probe CO', 'probe-co', 90002, 90002, 'America/Bogota')`,
    );
    await queryRunner.query(
      `CREATE TABLE probe_dates (
        id SERIAL PRIMARY KEY,
        "manufacturingPlantId" integer,
        "createdAt" timestamp NOT NULL DEFAULT now(),
        "doneAt" timestamp
      )`,
    );
  });

  afterEach(async () => {
    await queryRunner.rollbackTransaction();
    await queryRunner.release();
  });

  const instants = async (table: string, columns: string[]) =>
    (
      await queryRunner.query(
        `SELECT id, ${columns
          .map(
            (column) =>
              `to_char("${column}" AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') AS "${column}"`,
          )
          .join(', ')} FROM ${table} ORDER BY id`,
      )
    ).map((row: Record<string, string | number>) => ({
      ...row,
      id: Number(row.id),
    }));

  it('el esquema de pruebas (desde las entidades) ya no tiene fechas sin zona', async () => {
    await queryRunner.query(`DROP TABLE probe_dates`);
    const [{ count }] = await queryRunner.query(
      `SELECT count(*)::int AS count FROM information_schema.columns
        WHERE table_schema = 'public'
          AND data_type = 'timestamp without time zone'`,
    );
    expect(count).toBe(0);
  });

  it('convierte cada valor según quién lo escribió (huella de decimales y fecha)', async () => {
    await queryRunner.query(
      `INSERT INTO probe_dates (id, "manufacturingPlantId", "createdAt", "doneAt") VALUES
        (1, 90001, '2026-10-01 09:30:00.123456', NULL),
        (2, 90002, '2026-10-01 09:30:00', '2026-10-01 09:30:00.5'),
        (3, 90001, '2026-01-15 20:00:00.123', NULL),
        (4, 90002, '2026-01-15 20:00:00', NULL),
        (5, NULL, '2026-10-01 09:30:00', NULL)`,
    );

    await migration.up(queryRunner);

    expect(await instants('probe_dates', ['createdAt', 'doneAt'])).toEqual([
      // now() de Postgres (6 decimales): hora de México.
      { id: 1, createdAt: '2026-10-01T15:30:00', doneAt: null },
      // Sin decimales en Colombia: getColombiaNow() (Bogotá); con 1 decimal,
      // new Date() de Node en México.
      {
        id: 2,
        createdAt: '2026-10-01T14:30:00',
        doneAt: '2026-10-01T15:30:00',
      },
      // Antes de 2026-02-25, Node escribía en UTC.
      { id: 3, createdAt: '2026-01-15T20:00:00', doneAt: null },
      { id: 4, createdAt: '2026-01-15T20:00:00', doneAt: null },
      // Sin planta: nunca Bogotá.
      { id: 5, createdAt: '2026-10-01T15:30:00', doneAt: null },
    ]);

    const types = await queryRunner.query(
      `SELECT column_name, data_type, column_default
         FROM information_schema.columns
        WHERE table_name = 'probe_dates' AND column_name IN ('createdAt', 'doneAt')
        ORDER BY column_name`,
    );
    expect(types).toEqual([
      {
        column_name: 'createdAt',
        data_type: 'timestamp with time zone',
        column_default: 'now()',
      },
      {
        column_name: 'doneAt',
        data_type: 'timestamp with time zone',
        column_default: null,
      },
    ]);
    // La columna auxiliar no queda.
    expect(
      await queryRunner.query(
        `SELECT 1 FROM information_schema.columns
          WHERE table_name = 'probe_dates' AND column_name = '_colombia'`,
      ),
    ).toEqual([]);
  });

  it('se puede correr dos veces: lo ya convertido no se toca', async () => {
    await queryRunner.query(
      `INSERT INTO probe_dates (id, "manufacturingPlantId", "createdAt") VALUES
        (1, 90002, '2026-10-01 09:30:00')`,
    );
    await migration.up(queryRunner);
    const first = await instants('probe_dates', ['createdAt']);

    await expect(migration.up(queryRunner)).resolves.toBeUndefined();

    expect(await instants('probe_dates', ['createdAt'])).toEqual(first);
  });

  it('guarda el texto original de cada valor para poder revertir', async () => {
    await queryRunner.query(
      `INSERT INTO probe_dates (id, "manufacturingPlantId", "createdAt", "doneAt") VALUES
        (7, 90002, '2026-10-01 09:30:00', NULL)`,
    );

    await migration.up(queryRunner);

    expect(
      await queryRunner.query(
        `SELECT column_name, row_id, stored FROM timestamptz_migration_backup
          WHERE table_name = 'probe_dates' ORDER BY column_name`,
      ),
    ).toEqual([
      { column_name: 'createdAt', row_id: 7, stored: '2026-10-01 09:30:00' },
    ]);
  });

  it('las plantas guardan su zona; las nuevas toman la de México por omisión', async () => {
    const [plant] = await queryRunner.query(
      `INSERT INTO manufacturing_plant (name, link, lat, lng)
       VALUES ('Probe nueva', 'probe-nueva', 90003, 90003)
       RETURNING "timeZone"`,
    );
    expect(plant.timeZone).toBe('America/Mexico_City');
  });
});
