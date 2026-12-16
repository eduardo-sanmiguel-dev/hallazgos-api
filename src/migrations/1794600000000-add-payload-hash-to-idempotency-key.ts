import { type MigrationInterface, type QueryRunner } from 'typeorm';

/**
 * Agrega `payload_hash` (SHA-256 en hex, nullable) a `idempotency_key` para
 * detectar reutilización de una misma `Idempotency-Key` en la misma ruta con
 * un payload distinto (responde 422 IDEMPOTENCY_KEY_MISMATCH).
 *
 * Compatible con el código anterior durante recarga gradual de PM2: la columna
 * acepta NULL, así que las instancias previas siguen insertando sin ella y las
 * nuevas solo comparan el hash cuando ambos lados lo tienen.
 */
export class AddPayloadHashToIdempotencyKey1794600000000 implements MigrationInterface {
  name = 'AddPayloadHashToIdempotencyKey1794600000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "idempotency_key" ADD COLUMN IF NOT EXISTS "payload_hash" character varying(64)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "idempotency_key" DROP COLUMN IF EXISTS "payload_hash"`,
    );
  }
}
