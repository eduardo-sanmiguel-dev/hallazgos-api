import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { MailerService, type ISendMailOptions } from '@nestjs-modules/mailer';
import { DataSource } from 'typeorm';
import { randomUUID } from 'node:crypto';
import { readdir, stat, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { JwtService } from '../../auth/jwt.service.js';
import { User } from '../../users/entities/user.entity.js';
import { classifyMailError, retryDelay } from './mail-policy.js';
import {
  encryptionKey,
  unseal,
  seal,
  RESET_TOKEN_PLACEHOLDER,
} from './mail-payload.js';

/**
 * Motivo de una cuenta reanudada "a prueba" tras una pausa por buzón lleno
 * (ver probeQuotaPausedAccounts): no está pausada, pero el siguiente
 * resultado decide si vuelve a pausarse o si se libera todo lo bloqueado.
 */
const QUOTA_PROBE = 'sender_quota_probe';
/**
 * Bloqueados por el buzón lleno: los que estaban en cola al pausarse
 * (`sender_quota`) y los creados durante la pausa, que entran como `blocked`
 * sin categoría (mail-outbox.service). Sin los segundos, la reanudación
 * automática no soltaba los avisos creados mientras la cuenta estaba pausada.
 */
const QUOTA_BLOCKED =
  "COALESCE(last_error_category,'sender_quota')='sender_quota'";

/** La fila ya no es de este worker (otro lease o reconcile): no se toca más. */
export class MailLeaseLostError extends Error {}

/** Resultado de preparar un reset que no se envía (`undefined`: se envía). */
type ResetOutcome = { status: string; category: string } | undefined;

export interface Notification {
  id: string;
  event_id: string;
  provider_account: string;
  type: string;
  user_id: number;
  payload: string;
  attempt_count: number;
  max_attempts: number;
  expires_at: Date;
  lease_token: string;
  priority: number;
}

@Injectable()
export class MailDeliveryService {
  private readonly logger = new Logger('MailWorker');
  private lastCleanup = 0;
  private lastRetention = 0;
  constructor(
    private readonly db: DataSource,
    private readonly config: ConfigService,
    private readonly mailer: MailerService,
  ) {}

  event(event: string, fields: Record<string, unknown> = {}, alert = false) {
    const record = { component: 'mail-worker', event, ...fields };
    if (alert) this.logger.error(record);
    else this.logger.log(record);
  }

  async reconcile(): Promise<void> {
    // Never retry an interrupted SMTP attempt blindly: it may have been accepted.
    const lost: { id: string }[] = await this.db
      .query(`WITH changed AS (UPDATE email_notifications
      SET status='uncertain',last_error_category='worker_interrupted',lease_token=NULL,locked_until=NULL,updated_at=now()
      WHERE status='sending' AND locked_until < now() RETURNING id) SELECT * FROM changed`);
    if (lost.length)
      this.event(
        'mail_review_required',
        { category: 'worker_interrupted', count: lost.length },
        true,
      );
    const expired: { type: string; count: string }[] = await this.db
      .query(`WITH changed AS (
      UPDATE email_notifications SET status='expired',payload=NULL,updated_at=now()
      WHERE status IN ('pending','retry_wait','blocked') AND expires_at <= now() RETURNING type)
      SELECT type,count(*) AS count FROM changed GROUP BY type`);
    const expiredEvidence = expired
      .filter((row) => row.type !== 'reset')
      .reduce((count, row) => count + Number(row.count || 0), 0);
    if (expiredEvidence)
      this.event(
        'mail_review_required',
        { category: 'expired', count: expiredEvidence },
        true,
      );
    await this.probeQuotaPausedAccounts();
    await this.db
      .query(`UPDATE email_attempts a SET result='uncertain',category='worker_interrupted'
      FROM email_notifications n WHERE a.notification_id=n.id AND n.status='uncertain' AND a.result='sending'`);
    // Payloads contain PII/tokens; retain only unresolved ones and purge old
    // audit rows once per hour (instead of every 5 s poll).
    if (Date.now() - this.lastRetention > 3_600_000) {
      await this.db.query(
        `UPDATE email_notifications SET payload=NULL WHERE status IN ('cancelled','expired','accepted') AND payload IS NOT NULL`,
      );
      await this.db.query(
        `DELETE FROM email_attempts WHERE created_at < now()-interval '30 days'`,
      );
      await this.db.query(
        `DELETE FROM email_notifications WHERE status IN ('accepted','expired','cancelled') AND updated_at < now()-interval '90 days'`,
      );
      this.lastRetention = Date.now();
    }
    if (Date.now() - this.lastCleanup > 86_400_000) {
      await this.cleanupAttachments().catch(() =>
        this.event('mail_attachment_cleanup_failed', {}, true),
      );
      this.lastCleanup = Date.now();
    }
  }

  /**
   * Una cuenta pausada por buzón lleno (`sender_quota`) no se recuperaba
   * sola: había que correr `mail-admin resume` y, mientras nadie lo hacía,
   * los avisos vencían a las 24 h (en nov-2026 la cuenta pasó un mes pausada
   * y se perdieron miles de avisos). Cada 15 min se reanuda a prueba con un
   * solo correo bloqueado: si el buzón sigue lleno, ese envío la vuelve a
   * pausar sin otra alerta; si sale, `finish` libera los demás.
   */
  private async probeQuotaPausedAccounts() {
    await this.db.transaction(async (manager) => {
      const probed: { account: string }[] = await manager.query(
        `WITH changed AS (UPDATE email_provider_state SET paused=false,reason=$1,updated_at=now()
        WHERE paused AND reason='sender_quota' AND updated_at<=now()-interval '15 minutes'
        RETURNING account) SELECT * FROM changed`,
        [QUOTA_PROBE],
      );
      for (const { account } of probed) {
        await manager.query(
          `UPDATE email_notifications SET status='pending',next_attempt_at=now(),updated_at=now()
          WHERE id=(SELECT id FROM email_notifications
            WHERE provider_account=$1 AND status='blocked' AND ${QUOTA_BLOCKED} AND expires_at>now()
            ORDER BY priority,created_at LIMIT 1)`,
          [account],
        );
        this.event('mail_account_probe', { account });
      }
    });
  }

  private async cleanupAttachments() {
    const root = resolve(
      this.config.get<string>('MAIL_OUTBOX_DIR') || 'var/mail-outbox/blobs',
    );
    // Leer filas con payload bajo una transacción breve: nunca retener el
    // advisory lock ni la conexión DB durante el descifrado y el I/O de disco.
    const rows = await this.db.transaction(async (manager) => {
      const [lock] = await manager.query(
        'SELECT pg_try_advisory_xact_lock(722,1) AS acquired',
      );
      if (!lock.acquired) return null;
      return manager.query(
        `SELECT payload,(status='dead' AND last_error_category='payload_invalid') AS invalid
        FROM email_notifications WHERE payload IS NOT NULL`,
      ) as Promise<{ payload: string; invalid?: boolean }[]>;
    });
    if (!rows) return;

    const referenced = new Set<string>();
    const key = encryptionKey(this.config.get<string>('MAIL_OUTBOX_KEY'));
    // Decrypt every retained payload before deleting anything. A wrong key aborts cleanup safely.
    // Excepción: una fila que el worker ya marcó dead/payload_invalid no se
    // puede descifrar ni enviar, y conserva su payload para siempre; si
    // abortara aquí, una sola fila corrupta detendría la limpieza para
    // siempre y los blobs crecerían sin límite.
    let skipped = 0;
    for (const row of rows) {
      let options: ISendMailOptions;
      try {
        options = unseal<ISendMailOptions>(row.payload, key);
      } catch (error) {
        if (!row.invalid) throw error;
        skipped++;
        continue;
      }
      for (const attachment of (options.attachments ?? []) as {
        path?: string;
      }[]) {
        if (attachment.path) referenced.add(resolve(attachment.path));
      }
    }
    if (skipped)
      this.event('mail_attachment_cleanup_skipped_invalid', {
        count: skipped,
      });
    let names: string[];
    try {
      names = await readdir(root);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }
    for (const name of names) {
      // Only our direct blob children and abandoned temporary files are eligible.
      if (!/^(?:[a-f0-9]{64}|[a-f0-9-]{36}\.tmp)$/.test(name)) continue;
      const path = join(root, name);
      if (
        !referenced.has(path) &&
        (await stat(path)).mtimeMs < Date.now() - 86_400_000
      )
        await unlink(path);
    }
  }

  async due(): Promise<{ id: string; priority: number }[]> {
    return this.db.query(`SELECT n.id,n.priority FROM email_notifications n
      LEFT JOIN email_provider_state p ON p.account=n.provider_account
      WHERE n.status IN ('pending','retry_wait') AND n.next_attempt_at<=now()
        AND n.expires_at>now() AND NOT coalesce(p.paused,false)
      ORDER BY n.priority,n.next_attempt_at LIMIT 100`);
  }

  async claim(id: string): Promise<Notification | undefined> {
    return this.db.transaction(async (manager) => {
      const [row]: Notification[] = await manager.query(
        `SELECT * FROM email_notifications
        WHERE id=$1 AND status IN ('pending','retry_wait') AND next_attempt_at<=now() AND expires_at>now()
        `,
        [id],
      );
      if (!row) return;
      // Old pending jobs must not be silently routed through a different configured sender.
      if (row.provider_account !== this.config.get<string>('MAIL_USER')) {
        await manager.query(
          `UPDATE email_notifications SET status='blocked',last_error_category='sender_changed',updated_at=now() WHERE id=$1 AND status IN ('pending','retry_wait')`,
          [id],
        );
        this.event(
          'mail_review_required',
          { notification_id: id, category: 'sender_changed' },
          true,
        );
        return;
      }
      await manager.query(
        `INSERT INTO email_provider_state(account) VALUES($1) ON CONFLICT DO NOTHING`,
        [row.provider_account],
      );
      const lease = randomUUID();
      const [permission] = await manager.query(
        `WITH changed AS (UPDATE email_provider_state SET
        active_lease=$2,active_until=now()+interval '3 minutes',next_send_at=now()+interval '3 seconds',updated_at=now()
        WHERE account=$1 AND NOT paused AND next_send_at<=now() AND (active_until IS NULL OR active_until<now()) RETURNING account) SELECT * FROM changed`,
        [row.provider_account, lease],
      );
      if (!permission) return;
      const [claimed] = await manager.query(
        `WITH changed AS (UPDATE email_notifications SET status='sending',lease_token=$2,
        locked_until=now()+interval '3 minutes',attempt_count=attempt_count+1,updated_at=now() WHERE id=$1 AND status IN ('pending','retry_wait') AND next_attempt_at<=now() AND expires_at>now() RETURNING *) SELECT * FROM changed`,
        [id, lease],
      );
      if (!claimed) {
        await manager.query(
          `UPDATE email_provider_state SET active_lease=NULL,active_until=NULL WHERE account=$1 AND active_lease=$2`,
          [row.provider_account, lease],
        );
        return;
      }
      await manager.query(
        `INSERT INTO email_attempts(notification_id,attempt,result) VALUES($1,$2,'sending')`,
        [id, claimed.attempt_count],
      );
      return claimed;
    });
  }

  private async finish(
    row: Notification,
    status: string,
    category?: string,
    smtpCode?: number,
    messageId?: string,
  ) {
    await this.db.transaction(async (manager) => {
      // Use the same lock order as claim: provider first, notification second.
      const [provider]: { reason?: string }[] = await manager.query(
        'SELECT account,reason FROM email_provider_state WHERE account=$1 FOR UPDATE',
        [row.provider_account],
      );
      const probing = provider?.reason === QUOTA_PROBE;
      const changed: { id: string }[] = await manager.query(
        `WITH changed AS (UPDATE email_notifications SET status=$3,
        last_error_category=$4,provider_message_id=$5,next_attempt_at=$6,lease_token=NULL,locked_until=NULL,updated_at=now(),
        payload=CASE WHEN $3 IN ('accepted','expired','cancelled') THEN NULL ELSE payload END
        WHERE id=$1 AND lease_token=$2 AND status='sending' RETURNING id) SELECT * FROM changed`,
        [
          row.id,
          row.lease_token,
          status,
          category ?? null,
          messageId ?? null,
          new Date(Date.now() + retryDelay(row.attempt_count)),
        ],
      );
      if (!changed.length)
        throw new MailLeaseLostError(
          'Mail lease no longer belongs to this worker',
        );
      await manager.query(
        `UPDATE email_attempts SET result=$3,category=$4,smtp_code=$5
        WHERE notification_id=$1 AND attempt=$2`,
        [row.id, row.attempt_count, status, category ?? null, smtpCode ?? null],
      );
      await manager.query(
        `UPDATE email_provider_state SET active_lease=NULL,active_until=NULL,updated_at=now()
        WHERE account=$1 AND active_lease=$2`,
        [row.provider_account, row.lease_token],
      );
      if (status === 'blocked') {
        const paused = await manager.query(
          `WITH changed AS (UPDATE email_provider_state SET paused=true,reason=$2,updated_at=now()
          WHERE account=$1 AND NOT paused RETURNING account) SELECT * FROM changed`,
          [row.provider_account, category],
        );
        await manager.query(
          `UPDATE email_notifications SET status='blocked',last_error_category=$2,updated_at=now()
          WHERE provider_account=$1 AND status IN ('pending','retry_wait')`,
          [row.provider_account, category],
        );
        // Una prueba fallida no es un bloqueo nuevo: la alerta ya se dio.
        if (probing)
          this.event('mail_account_probe_failed', {
            category,
            account: row.provider_account,
          });
        else if (paused.length)
          this.event(
            'mail_account_blocked',
            { category, account: row.provider_account },
            true,
          );
      } else if (status === 'accepted' && probing) {
        // El buzón ya tiene espacio: sale todo lo que siga vigente.
        const released: { id: string }[] = await manager.query(
          `WITH changed AS (UPDATE email_notifications SET status='pending',next_attempt_at=now(),updated_at=now()
          WHERE provider_account=$1 AND status='blocked' AND ${QUOTA_BLOCKED} AND expires_at>now()
          RETURNING id) SELECT * FROM changed`,
          [row.provider_account],
        );
        await manager.query(
          `UPDATE email_provider_state SET reason=NULL,updated_at=now() WHERE account=$1 AND reason=$2`,
          [row.provider_account, QUOTA_PROBE],
        );
        // Mismo evento que `mail-admin resume`: lo escucha la alerta de recuperación.
        this.event('mail_account_resumed', {
          account: row.provider_account,
          automatic: true,
          released: released.length,
        });
      }
    });
    this.event(
      status === 'dead' || status === 'uncertain'
        ? 'mail_review_required'
        : 'mail_attempt',
      {
        notification_id: row.id,
        event_id: row.event_id,
        result: status,
        attempt: row.attempt_count,
        category,
      },
      status === 'dead' || status === 'uncertain',
    );
  }

  /** Un fallo reintentable pasa a `dead` si ya agotó intentos o expiró. */
  private retryOrDead(row: Notification): 'retry_wait' | 'dead' {
    return row.attempt_count >= row.max_attempts ||
      new Date(row.expires_at).getTime() <= Date.now()
      ? 'dead'
      : 'retry_wait';
  }

  /**
   * Valida el reset (usuario y token) y emite el token definitivo. Devuelve
   * el estado final si no debe enviarse; `undefined` si se envía. Los errores
   * que lanza (base de datos, emisión del token) son de infraestructura.
   */
  private async prepareReset(
    row: Notification,
    options: ISendMailOptions,
  ): Promise<ResetOutcome> {
    const user =
      row.user_id &&
      (await this.db.getRepository(User).findOne({
        where: { id: row.user_id, isActive: true },
        select: { id: true, password: true, email: true },
      }));
    const headers = options.headers as Record<string, string>;
    const token = headers?.['X-Comportarte-Reset-Token'];
    if (
      !user ||
      (user.email.trim().toLowerCase() !== String(options.to).toLowerCase() &&
        this.config.get('NODE_ENV') !== 'development')
    )
      return { status: 'cancelled', category: 'reset_user_changed' };
    try {
      new JwtService(this.config).verifyResetToken(token, user.password);
    } catch {
      return { status: 'expired', category: 'reset_token_expired' };
    }
    if (String(options.html).includes(RESET_TOKEN_PLACEHOLDER)) {
      // Mint once when the request reaches SMTP, then persist that exact token for retries.
      const issued = new JwtService(this.config).createResetToken(
        row.user_id,
        user.password,
      );
      options.html = String(options.html)
        .split(RESET_TOKEN_PLACEHOLDER)
        .join(issued);
      headers['X-Comportarte-Reset-Token'] = issued;
      const saved = await this.db.query(
        `WITH changed AS (UPDATE email_notifications
        SET payload=$3,expires_at=now()+interval '4 minutes',updated_at=now()
        WHERE id=$1 AND lease_token=$2 AND status='sending' RETURNING id) SELECT * FROM changed`,
        [
          row.id,
          row.lease_token,
          seal(
            options,
            encryptionKey(this.config.get<string>('MAIL_OUTBOX_KEY')),
          ),
        ],
      );
      if (!saved.length)
        throw new MailLeaseLostError('Reset mail lease lost before submission');
      row.expires_at = new Date(Date.now() + 240_000);
    }
    delete options.headers;
  }

  async process(id: string): Promise<void> {
    const row = await this.claim(id);
    if (!row) return;
    let options: ISendMailOptions;
    try {
      options = unseal<ISendMailOptions>(
        row.payload,
        encryptionKey(this.config.get<string>('MAIL_OUTBOX_KEY')),
      );
    } catch {
      // Solo un payload que no se puede descifrar es inválido: nunca podrá enviarse.
      await this.finish(row, 'dead', 'payload_invalid');
      return;
    }
    if (row.type === 'reset') {
      let outcome: ResetOutcome;
      try {
        outcome = await this.prepareReset(row, options);
      } catch (error) {
        if (error instanceof MailLeaseLostError) throw error;
        // Antes, un corte breve de la base (buscar al usuario, guardar el
        // token) dejaba el reset en dead/payload_invalid para siempre. SMTP
        // aún no se tocó: reintentar es seguro.
        this.event('mail_reset_preparation_failed', {
          notification_id: row.id,
          error: (error as Error)?.message ?? String(error),
        });
        await this.finish(
          row,
          this.retryOrDead(row),
          'reset_preparation_failed',
        );
        return;
      }
      // Fuera del try: si este finish falla (lease perdido), el error se
      // propaga en vez de convertirse en un segundo finish('dead').
      if (outcome) {
        await this.finish(row, outcome.status, outcome.category);
        return;
      }
    }
    // Refresh both DB leases while SMTP is active. A lost lease is never automatically resent.
    const timer = setInterval(() => {
      void this.db
        .transaction(async (manager) => {
          await manager.query(
            `UPDATE email_provider_state SET active_until=now()+interval '3 minutes' WHERE account=$1 AND active_lease=$2`,
            [row.provider_account, row.lease_token],
          );
          await manager.query(
            `UPDATE email_notifications SET locked_until=now()+interval '3 minutes' WHERE id=$1 AND lease_token=$2 AND status='sending'`,
            [row.id, row.lease_token],
          );
        })
        .catch(() =>
          this.event(
            'mail_lease_refresh_failed',
            { notification_id: row.id },
            true,
          ),
        );
    }, 30_000);
    try {
      let info: {
        messageId?: string;
        accepted?: unknown[];
        rejected?: unknown[];
      };
      try {
        info = await this.mailer.sendMail(options);
      } catch (error) {
        const policy = classifyMailError(error);
        const status =
          policy.status === 'retry_wait'
            ? this.retryOrDead(row)
            : policy.status;
        await this.finish(
          row,
          status,
          policy.category,
          (error as { responseCode?: number }).responseCode,
        );
        return;
      }
      // Do not classify a DB failure here as SMTP rejection: acceptance may already have happened.
      if (!info?.accepted?.length) {
        await this.finish(row, 'uncertain', 'acceptance_not_confirmed');
        return;
      }
      await this.finish(row, 'accepted', undefined, undefined, info.messageId);
      // Correo con varios destinatarios: el servidor puede rechazar a unos y
      // aceptar a los demás sin error. Antes cada uno tenía su fila y el
      // rechazo quedaba como "dead"; ahora se avisa aquí (sin direcciones).
      if (info.rejected?.length)
        this.event(
          'mail_review_required',
          {
            notification_id: row.id,
            event_id: row.event_id,
            category: 'recipients_rejected',
            count: info.rejected.length,
          },
          true,
        );
    } finally {
      clearInterval(timer);
    }
  }

  async metrics() {
    await this.db
      .query(`INSERT INTO email_worker_heartbeat(name) VALUES('mail-worker')
      ON CONFLICT(name) DO UPDATE SET updated_at=now()`);
    const [metrics] = await this.db.query(`SELECT
      count(*) FILTER (WHERE status IN ('pending','retry_wait'))::int AS pending,
      count(*) FILTER (WHERE status='blocked')::int AS blocked,
      count(*) FILTER (WHERE status IN ('dead','uncertain'))::int AS review,
      coalesce(extract(epoch FROM now()-min(n.created_at) FILTER (WHERE status IN ('pending','retry_wait') AND next_attempt_at<=now() AND NOT coalesce(p.paused,false))),0)::int AS oldest_seconds
      FROM email_notifications n LEFT JOIN email_provider_state p ON p.account=n.provider_account`);
    this.event('mail_heartbeat', metrics);
    if (metrics.pending && metrics.oldest_seconds > 300)
      this.event('mail_backlog', metrics, true);
  }
}
