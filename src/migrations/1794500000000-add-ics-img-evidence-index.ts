import { type MigrationInterface, type QueryRunner } from 'typeorm';

/**
 * Índice sobre `ics."imgEvidence"` para `evidence-image-access.middleware`.
 * Cuando una imagen no corresponde a un hallazgo, el middleware consulta `ics`
 * por `"imgEvidence"` para verificar la planta del usuario; sin índice cada
 * imagen de ICS (o archivo inexistente) recorría la tabla completa.
 *
 * Solo agrega un índice (`IF NOT EXISTS`): compatible con el código anterior.
 */
export class AddIcsImgEvidenceIndex1794500000000 implements MigrationInterface {
  name = 'AddIcsImgEvidenceIndex1794500000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      'CREATE INDEX IF NOT EXISTS "IDX_ics_imgEvidence" ON "ics" ("imgEvidence")',
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query('DROP INDEX IF EXISTS "IDX_ics_imgEvidence"');
  }
}
