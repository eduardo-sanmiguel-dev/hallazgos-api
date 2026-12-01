import { type MigrationInterface, type QueryRunner } from 'typeorm';

/**
 * Índice de los correos de restablecimiento por fecha de creación.
 *
 * "Olvidé mi contraseña" ahora revisa, antes de encolar un correo, si la
 * cuenta ya pidió uno hace poco y cuántos se pidieron en la última hora
 * (MailOutboxService.reset). Sin el índice, cada solicitud recorría toda la
 * tabla de correos. Parcial (solo type = 'reset'): pequeño y sin costo para
 * los demás avisos.
 *
 * Compatible con el código anterior (no lo usa). IF NOT EXISTS la hace segura
 * si se corre dos veces.
 */
export class AddResetMailRecentIndex1794300000000 implements MigrationInterface {
  name = 'AddResetMailRecentIndex1794300000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS email_notifications_reset_recent ON email_notifications (created_at, user_id) WHERE type = 'reset'`,
    );
  }

  /** Quita solo el índice que agregó `up`. */
  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS email_notifications_reset_recent`,
    );
  }
}
