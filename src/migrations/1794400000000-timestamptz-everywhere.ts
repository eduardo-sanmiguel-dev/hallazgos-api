import { type MigrationInterface, type QueryRunner } from 'typeorm';

/**
 * Todas las fechas pasan a `timestamptz` y cada planta guarda su zona horaria.
 *
 * Por qué: las columnas `timestamp without time zone` guardaban la hora de
 * pared de quien escribía, y eso cambió con el tiempo (servidor en UTC hasta
 * ~2026-02-25, luego en México; getColombiaNow() con hora de Bogotá en
 * plantas de Colombia; now() de Postgres siempre en México). Para mostrarlas
 * había que adivinar la zona con tablas de cortes y huellas; en Colombia se
 * veían 1 h corridas y las anteriores a feb-2026, 6 h. Con `timestamptz` cada
 * valor es un instante y la zona solo importa al mostrarlo
 * (manufacturing_plant."timeZone").
 *
 * Cómo se convierte cada valor (análisis de solo lectura sobre una copia de
 * producción del 2026-12-10; 87 columnas en 43 tablas): la huella de los
 * decimales del segundo dice quién lo escribió.
 * - 4 a 6 decimales: now() / CURRENT_TIMESTAMP de Postgres → México.
 * - Sin decimales, en una planta de Colombia desde 2026-02-05 10:28 (push de
 *   dde2a17): getColombiaNow() → Bogotá.
 * - Lo demás: new Date() de Node → UTC antes de 2026-02-25, México después.
 * evidence.createdAt y solutionDate conservan su tabla de cortes ya validada
 * (evidence-storage-timezones.ts, retirada con esta migración), y en
 * updatedAt / startProcessDate / reassignedAt un valor con el mismo texto que
 * el registro o el cierre es ese mismo instante (se escribió en el mismo
 * guardado).
 *
 * Reversible: el texto original de cada valor queda en
 * timestamptz_migration_backup y `down` lo restaura tal cual.
 *
 * Compatibilidad con el código anterior (PM2 recarga una instancia a la vez):
 * lee y escribe Date sin cambios; node-postgres manda el Date con su desfase,
 * así que las escrituras de México quedan bien. Solo un getColombiaNow() de la
 * instancia vieja en esos segundos quedaría 1 h corrido.
 *
 * Idempotente: solo convierte las columnas que siguen sin zona.
 */
export class TimestamptzEverywhere1794400000000 implements MigrationInterface {
  name = 'TimestamptzEverywhere1794400000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE countries ADD COLUMN IF NOT EXISTS "timeZone" varchar NOT NULL DEFAULT 'America/Mexico_City'`,
    );
    await queryRunner.query(
      `UPDATE countries SET "timeZone" = 'America/Bogota' WHERE name = 'Colombia'`,
    );
    await queryRunner.query(
      `ALTER TABLE manufacturing_plant ADD COLUMN IF NOT EXISTS "timeZone" varchar NOT NULL DEFAULT 'America/Mexico_City'`,
    );
    await queryRunner.query(
      `UPDATE manufacturing_plant mp SET "timeZone" = c."timeZone"
         FROM countries c WHERE c.id = mp."countryId"`,
    );

    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS timestamptz_migration_columns (
         table_name text NOT NULL,
         column_name text NOT NULL,
         column_default text,
         PRIMARY KEY (table_name, column_name))`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS timestamptz_migration_backup (
         table_name text NOT NULL,
         column_name text NOT NULL,
         row_id integer NOT NULL,
         stored text NOT NULL,
         PRIMARY KEY (table_name, column_name, row_id))`,
    );

    // Reglas de conversión (funciones temporales de esta sesión).
    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION pg_temp.wall_to_instant(v timestamp, colombia boolean)
       RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
         SELECT CASE
           WHEN v IS NULL THEN NULL
           WHEN length(split_part(v::text, '.', 2)) > 3
             THEN v AT TIME ZONE 'America/Mexico_City'
           WHEN length(split_part(v::text, '.', 2)) = 0 AND colombia
                AND v >= '2026-02-05 10:28:00'
             THEN v AT TIME ZONE 'America/Bogota'
           WHEN v < '2026-02-25 00:00:00' THEN v AT TIME ZONE 'UTC'
           ELSE v AT TIME ZONE 'America/Mexico_City'
         END $$`,
    );
    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION pg_temp.evidence_created(v timestamp, colombia boolean)
       RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
         SELECT CASE
           WHEN v IS NULL THEN NULL
           WHEN v < '2026-02-05 10:28:00' THEN v AT TIME ZONE 'UTC'
           WHEN v < '2026-02-25 00:00:00' THEN
             v AT TIME ZONE CASE WHEN colombia THEN 'America/Bogota' ELSE 'UTC' END
           ELSE v AT TIME ZONE CASE WHEN colombia THEN 'America/Bogota' ELSE 'America/Mexico_City' END
         END $$`,
    );
    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION pg_temp.evidence_solution(v timestamp, colombia boolean)
       RETURNS timestamptz LANGUAGE sql IMMUTABLE AS $$
         SELECT CASE
           WHEN v IS NULL THEN NULL
           WHEN v < '2026-02-25 00:00:00' THEN v AT TIME ZONE 'UTC'
           WHEN v < '2026-04-06 09:36:00' THEN v AT TIME ZONE 'America/Mexico_City'
           ELSE v AT TIME ZONE CASE WHEN colombia THEN 'America/Bogota' ELSE 'America/Mexico_City' END
         END $$`,
    );

    const columns: Array<{
      table: string;
      column: string;
      columnDefault: string | null;
    }> = await queryRunner.query(
      `SELECT table_name AS "table", column_name AS "column",
              column_default AS "columnDefault"
         FROM information_schema.columns
        WHERE table_schema = 'public'
          AND data_type = 'timestamp without time zone'
        ORDER BY table_name, column_name`,
    );
    const byTable = new Map<string, typeof columns>();
    for (const column of columns) {
      byTable.set(column.table, [
        ...(byTable.get(column.table) ?? []),
        column,
      ]);
    }

    for (const [table, tableColumns] of byTable) {
      const [{ hasPlant }] = await queryRunner.query(
        `SELECT EXISTS (
           SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = $1
              AND column_name = 'manufacturingPlantId') AS "hasPlant"`,
        [table],
      );

      for (const { column, columnDefault } of tableColumns) {
        await queryRunner.query(
          `INSERT INTO timestamptz_migration_columns VALUES ($1, $2, $3)
           ON CONFLICT DO NOTHING`,
          [table, column, columnDefault],
        );
        await queryRunner.query(
          `INSERT INTO timestamptz_migration_backup
           SELECT $1, $2, id, "${column}"::text FROM "${table}"
            WHERE "${column}" IS NOT NULL
           ON CONFLICT DO NOTHING`,
          [table, column],
        );
        if (columnDefault) {
          await queryRunner.query(
            `ALTER TABLE "${table}" ALTER COLUMN "${column}" DROP DEFAULT`,
          );
        }
      }

      // Planta de Colombia por fila (las expresiones USING no admiten
      // subconsultas).
      const colombia = hasPlant ? '"_colombia"' : 'false';
      if (hasPlant) {
        await queryRunner.query(
          `ALTER TABLE "${table}" ADD COLUMN IF NOT EXISTS "_colombia" boolean NOT NULL DEFAULT false`,
        );
        await queryRunner.query(
          `UPDATE "${table}" t SET "_colombia" = true
             FROM manufacturing_plant mp
            WHERE mp.id = t."manufacturingPlantId"
              AND mp."timeZone" = 'America/Bogota'`,
        );
      }

      const names = new Set(tableColumns.map(({ column }) => column));
      const using = (column: string) => {
        const general = `pg_temp.wall_to_instant("${column}", ${colombia})`;
        if (table !== 'evidence') return general;
        if (column === 'createdAt') {
          return `pg_temp.evidence_created("createdAt", ${colombia})`;
        }
        if (column === 'solutionDate') {
          return `pg_temp.evidence_solution("solutionDate", ${colombia})`;
        }
        // Mismo texto que el registro o el cierre: el mismo instante.
        const anchors = [
          names.has('createdAt') &&
            `WHEN "${column}" = "createdAt" THEN pg_temp.evidence_created("createdAt", ${colombia})`,
          names.has('solutionDate') &&
            `WHEN "${column}" = "solutionDate" THEN pg_temp.evidence_solution("solutionDate", ${colombia})`,
        ].filter(Boolean);
        return anchors.length
          ? `CASE ${anchors.join(' ')} ELSE ${general} END`
          : general;
      };

      // Una sola sentencia: cada USING ve los valores originales.
      await queryRunner.query(
        `ALTER TABLE "${table}" ${tableColumns
          .map(
            ({ column }) =>
              `ALTER COLUMN "${column}" TYPE timestamptz USING ${using(column)}`,
          )
          .join(', ')}`,
      );

      for (const { column, columnDefault } of tableColumns) {
        if (columnDefault) {
          await queryRunner.query(
            `ALTER TABLE "${table}" ALTER COLUMN "${column}" SET DEFAULT now()`,
          );
        }
      }
      if (hasPlant) {
        await queryRunner.query(
          `ALTER TABLE "${table}" DROP COLUMN IF EXISTS "_colombia"`,
        );
      }
    }
  }

  /** Vuelve a `timestamp` con el texto original de cada valor. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    const [{ exists }] = await queryRunner.query(
      `SELECT to_regclass('public.timestamptz_migration_columns') IS NOT NULL AS exists`,
    );
    if (exists) {
      const columns: Array<{
        table: string;
        column: string;
        columnDefault: string | null;
      }> = await queryRunner.query(
        `SELECT table_name AS "table", column_name AS "column",
                column_default AS "columnDefault"
           FROM timestamptz_migration_columns ORDER BY 1, 2`,
      );
      for (const { table, column, columnDefault } of columns) {
        await queryRunner.query(
          `ALTER TABLE "${table}" ALTER COLUMN "${column}" DROP DEFAULT`,
        );
        await queryRunner.query(
          `ALTER TABLE "${table}" ALTER COLUMN "${column}" TYPE timestamp
           USING "${column}" AT TIME ZONE 'America/Mexico_City'`,
        );
        await queryRunner.query(
          `UPDATE "${table}" t SET "${column}" = b.stored::timestamp
             FROM timestamptz_migration_backup b
            WHERE b.table_name = $1 AND b.column_name = $2 AND b.row_id = t.id`,
          [table, column],
        );
        if (columnDefault) {
          await queryRunner.query(
            `ALTER TABLE "${table}" ALTER COLUMN "${column}" SET DEFAULT ${columnDefault}`,
          );
        }
      }
    }
    await queryRunner.query(`DROP TABLE IF EXISTS timestamptz_migration_backup`);
    await queryRunner.query(
      `DROP TABLE IF EXISTS timestamptz_migration_columns`,
    );
    await queryRunner.query(
      `ALTER TABLE manufacturing_plant DROP COLUMN IF EXISTS "timeZone"`,
    );
    await queryRunner.query(
      `ALTER TABLE countries DROP COLUMN IF EXISTS "timeZone"`,
    );
  }
}
