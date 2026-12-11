import {
  RESET_TOKEN_PLACEHOLDER,
  UNSUBSCRIBE_URL_PLACEHOLDER,
} from './outbox/mail-payload.js';
import type { EntityManager } from 'typeorm';
import type { ISendMailOptions } from '@nestjs-modules/mailer';
import { MailOutboxService } from './outbox/mail-outbox.service.js';
import { MailerService } from '@nestjs-modules/mailer';
import { existsSync } from 'fs';
import { join } from 'path';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { durantionToTime, formatDateTime } from '../shared/utils/index.js';
import { Evidence } from '../evidences/entities/evidence.entity.js';
import { ENV_DEVELOPMENT } from '../shared/constants/index.js';
import { priorityLabel } from '../shared/constants/priority.js';
import { User } from '../users/entities/user.entity.js';
import {
  LOGO_ATTACHMENTS,
  MAIL_THEMES,
  type MailThemeName,
  dateTile,
  deadlineTile,
  evidenceDetails,
  evidenceSteps,
  mailTheme,
  photosView,
  preheader,
  priorityTile,
  resolutionTile,
  textTile,
  tileRow,
} from './mail.view.js';

// Carpeta local de imágenes (src/mail o dist/mail → <proyecto>/public/...).
// Antes se armaba como __dirname + '../../../public/...' (sin separador):
// "dist/mail../../../public" solo funciona en Windows, que normaliza la ruta;
// en Linux la carpeta "mail.." no existe y el adjunto fallaba.
export const LOCAL_EVIDENCE_IMAGES_DIR = join(
  import.meta.dirname,
  '..',
  '..',
  'public',
  'static',
  'images',
  'evidences',
);

/** Adjuntos locales en todos los entornos: las URLs de imágenes exigen sesión. */
const localImagePath = (fileName: string) => {
  if (!/^[^\\/\0]+$/.test(fileName))
    throw new Error('Nombre de imagen no válido');
  return join(LOCAL_EVIDENCE_IMAGES_DIR, fileName);
};

// Mismo mapeo que el dashboard (shared/constants/priority).
const getPriorityLabel = priorityLabel;

const getRemainingDays = (
  createdAt?: Date | null,
  priorityDays?: number | null,
) => {
  if (!createdAt || !priorityDays) return '';
  const dueDate = new Date(createdAt);
  dueDate.setDate(dueDate.getDate() + priorityDays);
  const now = new Date();
  const diffMs = dueDate.getTime() - now.getTime();
  return `${Math.ceil(diffMs / (1000 * 60 * 60 * 24))}`;
};

const formatDayLabel = (days: number) =>
  `${days} ${Math.abs(days) === 1 ? 'día' : 'días'}`;

// Same rule as the UI: partial days count as a full day, and it is on time
// when it was closed within createdAt + priorityDays.
const getResolution = (
  createdAt?: Date | null,
  solutionDate?: Date | null,
  priorityDays?: number | null,
) => {
  if (!createdAt || !solutionDate) return null;

  const diffMs =
    new Date(solutionDate).getTime() - new Date(createdAt).getTime();

  if (Number.isNaN(diffMs)) return null;

  const days = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

  if (!priorityDays) {
    return { daysLabel: formatDayLabel(days), statusLabel: '', isOnTime: true };
  }

  const isOnTime = days <= priorityDays;

  return {
    daysLabel: formatDayLabel(days),
    statusLabel: isOnTime
      ? 'En tiempo'
      : `Fuera de tiempo (${formatDayLabel(days - priorityDays)})`,
    isOnTime,
  };
};

// Separados con coma, como en los detalles del correo (antes " / ").
const names = (users: User[]) => users.map(({ name }) => name).join(', ');

type ImageField = 'imgEvidence' | 'imgProcess' | 'imgSolution';

/**
 * Foto que nunca existió: la carga histórica del 4-may-2026 (hallazgos
 * 3176-3496, desde Excel) la dejó en todos sus hallazgos. Que falte es lo
 * esperado; una foto real que falte sí se avisa.
 */
const HISTORICAL_LOAD_IMAGE = 'seed-evidence.png';
const IMAGE_FIELDS: ImageField[] = ['imgEvidence', 'imgProcess', 'imgSolution'];

@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private MAIL_USER_APP: string = '';
  private FRONTEND_URL: string = '';
  private readonly environment: string;
  private readonly pathImage: (fileName: string) => string;

  constructor(
    private readonly mailerService: MailerService,
    private readonly configService: ConfigService,
    @Optional() private readonly outbox?: MailOutboxService,
  ) {
    this.MAIL_USER_APP = this.configService.get<string>('email.user');
    this.FRONTEND_URL = this.configService.get<string>('frontendUrl');
    this.environment = this.configService.get<string>('environment');
    this.pathImage = localImagePath;
  }

  get capturingMail(): boolean {
    return this.outbox?.capturing ?? false;
  }

  async withOutbox<T>(
    manager: EntityManager,
    work: () => Promise<T>,
  ): Promise<T> {
    if (!this.outbox) throw new Error('Mail outbox provider is missing');
    return this.outbox.capture(manager, work);
  }

  /**
   * `to` puede ser una lista: el outbox guarda un solo correo para todos
   * (ver MailOutboxService.enqueue).
   */
  private async send(options: ISendMailOptions): Promise<void> {
    if (this.outbox?.capturing) return this.outbox.enqueue(options);
    // Only isolated rendering/transport tests instantiate without an outbox.
    if (this.outbox)
      throw new Error('Mail must be saved with its business transaction');
    for (const to of [options.to].flat())
      await this.mailerService.sendMail({ ...options, to });
  }

  /** Correos de los destinatarios (en desarrollo, solo la cuenta de prueba). */
  private recipients(users: User[]) {
    return this.emailTest ? [this.emailTest] : users.map(({ email }) => email);
  }

  get emailTest() {
    if (this.environment === ENV_DEVELOPMENT) {
      return 'eduardo-266@hotmail.com';
    }
    return '';
  }

  /** Remitente con el nombre del sistema y el aviso: "ComportArte (…)". */
  private sender(notice: string) {
    return `"ComportArte (${notice})" <${this.MAIL_USER_APP}>`;
  }

  /**
   * Mismo asunto en todos los avisos de un hallazgo: el cliente de correo los
   * agrupa en una conversación (antes era "Planta - Criterio" y mezclaba
   * hallazgos distintos). El aviso se distingue por el remitente.
   */
  private subject(evidence: Evidence) {
    return `Hallazgo #${evidence.id} · ${evidence.manufacturingPlant.name} - ${evidence.mainType.name}`;
  }

  /**
   * Detalle del hallazgo en la UI (botón "Ver hallazgo"). Sin FRONTEND_URL
   * válida, vacío: la plantilla omite el botón.
   */
  private viewUrl(evidence: Evidence) {
    try {
      return new URL(
        `/hallazgos?evidenceId=${evidence.id}`,
        this.FRONTEND_URL,
      ).toString();
    } catch {
      return '';
    }
  }

  /**
   * Enlace de baja de los avisos a toda la planta: va en el pie (como
   * marcador, ver UNSUBSCRIBE_URL_PLACEHOLDER) y en List-Unsubscribe, que
   * los clientes de correo muestran como "Cancelar suscripción". Los avisos
   * personales no lo llevan. Sin FRONTEND_URL válida, sin enlace.
   *
   * Es el mismo para todos (sin token personal): así el aviso sale en un
   * solo correo para todos sus destinatarios. La página pide iniciar sesión.
   * Los enlaces con token de correos anteriores siguen funcionando.
   */
  private unsubscribe(plantWide?: boolean) {
    if (!plantWide) return {};
    try {
      const url = new URL('/unsubscribe', this.FRONTEND_URL);
      return {
        context: { unsubscribeUrl: UNSUBSCRIBE_URL_PLACEHOLDER },
        headers: { 'List-Unsubscribe': `<${url.toString()}>` },
      };
    } catch {
      return {};
    }
  }

  /** Si la foto está en disco (separado para poder simularlo en pruebas). */
  protected imageOnDisk(fileName: string): boolean {
    try {
      return existsSync(this.pathImage(fileName));
    } catch {
      return false;
    }
  }

  /**
   * Copia del hallazgo sin las fotos que no están en disco (p. ej. hallazgos
   * del seeder con "seed-evidence.png"). Antes el adjunto fallaba con ENOENT
   * al congelar el correo y, como el correo se guarda en la misma transacción,
   * revertía el cambio de estado (500 al cerrar el hallazgo). Sin la foto el
   * correo sale igual y la plantilla no apunta a un adjunto inexistente.
   */
  private withStoredImages(evidence: Evidence): Evidence {
    const missing = IMAGE_FIELDS.filter(
      (field) => evidence[field] && !this.imageOnDisk(evidence[field]),
    );
    if (missing.length === 0) return evidence;
    const expected = missing.every(
      (field) => evidence[field] === HISTORICAL_LOAD_IMAGE,
    );
    this.logger[expected ? 'debug' : 'warn'](
      `Hallazgo #${evidence.id}: el correo sale sin ${missing
        .map((field) => `${field} (${evidence[field]})`)
        .join(', ')} porque la imagen no existe en disco`,
    );
    const copy = { ...evidence } as Evidence;
    for (const field of missing) copy[field] = '';
    return copy;
  }

  /** Fotos del hallazgo que existen, como adjuntos en línea (CID). */
  private imageAttachments(evidence: Evidence, fields: ImageField[]) {
    return fields
      .filter((field) => !!evidence[field])
      .map((field) => ({
        filename: evidence[field],
        path: this.pathImage(evidence[field]),
        cid: field,
      }));
  }

  /** Datos comunes de los avisos de un hallazgo (encabezado, seguimiento, detalles). */
  private evidenceContext(
    evidence: Evidence,
    themeName: MailThemeName,
    cancelled?: { at: string; by: string },
  ) {
    const theme = mailTheme(
      themeName,
      `Hallazgos · ${evidence.manufacturingPlant.name}`,
      // Reasignar no cambia el estatus: se ve con el color del actual.
      themeName === 'reassign' ? evidence.status : undefined,
    );

    return {
      year: new Date().getFullYear(),
      theme,
      title: `Hallazgo #${evidence.id}`,
      subtitle: `${evidence.mainType.name} · ${evidence.secondaryType.name}`,
      id: evidence.id,
      manufacturingPlant: evidence.manufacturingPlant.name,
      mainType: evidence.mainType.name,
      secondaryType: evidence.secondaryType.name,
      zone: evidence.zone.name,
      descripcion: evidence.description || '',
      userWhoCreated: evidence.user.name,
      createdAt: formatDateTime(
        evidence.createdAt,
        evidence.manufacturingPlant.timeZone,
      ),
      supervisor: names(evidence.supervisors),
      priorityLabel: getPriorityLabel(evidence.priorityDays),
      remainingDays: getRemainingDays(
        evidence.createdAt,
        evidence.priorityDays,
      ),
      viewUrl: this.viewUrl(evidence),
      // Plantillas estrictas: vacío salvo en avisos a la planta (unsubscribe).
      unsubscribeUrl: '',
      steps: evidenceSteps(evidence, theme.accent, cancelled),
      details: evidenceDetails(evidence),
    };
  }

  private evidencePhoto(evidence: Evidence) {
    return evidence.imgEvidence
      ? {
          cid: 'imgEvidence',
          caption: 'Hallazgo',
          color: MAIL_THEMES.create.accent,
        }
      : null;
  }

  /**
   * Foto del hallazgo y, si ya pasó por "En progreso", la del avance
   * (reasignado y cancelado: el hallazgo puede estar en cualquiera).
   */
  private progressPhotos(evidence: Evidence) {
    return photosView(evidence.imgProcess ? 'Antes y avance' : 'Evidencia', [
      this.evidencePhoto(evidence),
      this.processPhoto(evidence),
    ]);
  }

  /** Foto con la que se pasó a "En progreso" (avance). */
  private processPhoto(evidence: Evidence) {
    return evidence.imgProcess
      ? {
          cid: 'imgProcess',
          caption: 'Avance',
          color: MAIL_THEMES.inProgress.accent,
        }
      : null;
  }

  /**
   * Avisos de un hallazgo (crear, reasignar, solucionar, cancelar): un correo
   * para todos los `users`, armado una vez (el contenido no depende del
   * destinatario).
   */
  async sendCreate({
    users,
    evidenceCurrent,
    plantWide,
  }: {
    users: User[];
    evidenceCurrent: Evidence;
    plantWide?: boolean;
  }) {
    evidenceCurrent = this.withStoredImages(evidenceCurrent);
    const base = this.evidenceContext(evidenceCurrent, 'create');
    const unsubscribe = this.unsubscribe(plantWide);

    return this.send({
      to: this.recipients(users),
      from: this.sender('hallazgo creado'),
      subject: this.subject(evidenceCurrent),
      template: './create',
      headers: unsubscribe.headers,
      context: {
        ...base,
        ...unsubscribe.context,
        preheader: preheader(
          `${base.userWhoCreated} reportó en ${base.zone}: ${base.descripcion}`,
        ),
        tiles: tileRow([
          ['Prioridad', priorityTile(evidenceCurrent.priorityDays)],
          ['Plazo', deadlineTile(base.remainingDays)],
          [
            'Registrado',
            dateTile(
              evidenceCurrent.createdAt,
              evidenceCurrent.manufacturingPlant.timeZone,
            ),
          ],
        ]),
        ...photosView('Evidencia', [this.evidencePhoto(evidenceCurrent)]),
      },
      attachments: [
        ...this.imageAttachments(evidenceCurrent, ['imgEvidence']),
        ...LOGO_ATTACHMENTS,
      ],
    });
  }

  async sendReassign({
    users,
    reassignedBy,
    evidenceCurrent,
    previousResponsibles,
    currentResponsibles,
  }: {
    users: User[];
    reassignedBy: User;
    evidenceCurrent: Evidence;
    previousResponsibles: User[];
    currentResponsibles: User[];
  }) {
    evidenceCurrent = this.withStoredImages(evidenceCurrent);
    const base = this.evidenceContext(evidenceCurrent, 'reassign');
    const current =
      currentResponsibles.length > 0
        ? names(currentResponsibles)
        : 'Sin responsables asignados';

    return this.send({
      to: this.recipients(users),
      from: this.sender('hallazgo reasignado'),
      subject: this.subject(evidenceCurrent),
      template: './reassign',
      context: {
        ...base,
        preheader: preheader(
          `${reassignedBy.name} lo reasignó. Ahora a cargo: ${current}`,
        ),
        reassignedBy: reassignedBy.name,
        previousResponsibles:
          previousResponsibles.length > 0
            ? names(previousResponsibles)
            : 'Sin responsables previos',
        currentResponsibles: current,
        reassignedAt: formatDateTime(
          evidenceCurrent.reassignedAt || evidenceCurrent.updatedAt,
          evidenceCurrent.manufacturingPlant.timeZone,
        ),
        tiles: tileRow([
          ['Prioridad', priorityTile(evidenceCurrent.priorityDays)],
          ['Plazo', deadlineTile(base.remainingDays)],
          [
            'Registrado',
            dateTile(
              evidenceCurrent.createdAt,
              evidenceCurrent.manufacturingPlant.timeZone,
            ),
          ],
        ]),
        ...this.progressPhotos(evidenceCurrent),
      },
      attachments: [
        ...this.imageAttachments(evidenceCurrent, [
          'imgEvidence',
          'imgProcess',
        ]),
        ...LOGO_ATTACHMENTS,
      ],
    });
  }

  async sendSolution({
    users,
    evidenceCurrent,
    plantWide,
  }: {
    users: User[];
    evidenceCurrent: Evidence;
    plantWide?: boolean;
  }) {
    evidenceCurrent = this.withStoredImages(evidenceCurrent);
    const unsubscribe = this.unsubscribe(plantWide);
    const resolution = getResolution(
      evidenceCurrent.createdAt,
      evidenceCurrent.solutionDate,
      evidenceCurrent.priorityDays,
    );
    const base = this.evidenceContext(evidenceCurrent, 'solution');
    const closedBy = evidenceCurrent.closedBy?.name || '';

    return this.send({
      to: this.recipients(users),
      from: this.sender('hallazgo solucionado'),
      subject: this.subject(evidenceCurrent),
      template: './solution',
      headers: unsubscribe.headers,
      context: {
        ...base,
        ...unsubscribe.context,
        preheader: preheader(
          [
            `Solucionado${resolution ? ` en ${resolution.daysLabel}` : ''}`,
            resolution?.statusLabel,
            evidenceCurrent.descriptionSolution,
          ]
            .filter(Boolean)
            .join(' · '),
        ),
        descripcionSolucion: evidenceCurrent.descriptionSolution || '',
        // Quién lo inició y quién lo cerró (vacío en hallazgos anteriores a
        // que se registrara; la plantilla lo omite).
        startedBy: evidenceCurrent.startedBy?.name || '',
        startProcessDate: evidenceCurrent.startProcessDate
          ? formatDateTime(
              evidenceCurrent.startProcessDate,
              evidenceCurrent.manufacturingPlant.timeZone,
            )
          : '',
        closedBy,
        solutionDate: formatDateTime(
          evidenceCurrent.solutionDate,
          evidenceCurrent.manufacturingPlant.timeZone,
        ),
        durantionToTime: durantionToTime(
          evidenceCurrent.createdAt,
          evidenceCurrent.solutionDate,
        ),
        resolutionDays: resolution?.daysLabel || '',
        resolutionStatus: resolution?.statusLabel || '',
        resolutionOnTime: resolution?.isOnTime ?? true,
        tiles: tileRow([
          ['Resuelto en', resolutionTile(resolution)],
          ['Prioridad', priorityTile(evidenceCurrent.priorityDays)],
          [
            'Solucionado',
            dateTile(
              evidenceCurrent.solutionDate,
              evidenceCurrent.manufacturingPlant.timeZone,
            ),
          ],
        ]),
        // Hallazgo, avance (si pasó por "En progreso") y solución.
        ...photosView(
          evidenceCurrent.imgProcess
            ? 'Antes, avance y después'
            : 'Antes y después',
          [
            this.evidencePhoto(evidenceCurrent),
            this.processPhoto(evidenceCurrent),
            evidenceCurrent.imgSolution
              ? {
                  cid: 'imgSolution',
                  caption: 'Solución',
                  color: MAIL_THEMES.solution.accent,
                }
              : null,
          ],
        ),
      },
      attachments: [
        ...this.imageAttachments(evidenceCurrent, [
          'imgEvidence',
          'imgProcess',
          'imgSolution',
        ]),
        ...LOGO_ATTACHMENTS,
      ],
    });
  }

  async sendInProgress({
    user,
    startedBy,
    evidenceCurrent,
  }: {
    user: User;
    startedBy: User;
    evidenceCurrent: Evidence;
  }) {
    // Quien lo inició es quien hizo la petición, aunque la entidad no lo traiga.
    const evidence = {
      ...this.withStoredImages(evidenceCurrent),
      startedBy,
    } as Evidence;
    const base = this.evidenceContext(evidence, 'inProgress');

    return this.send({
      to: this.emailTest || user.email,
      from: this.sender('hallazgo en progreso'),
      subject: this.subject(evidence),
      template: './in-progress',
      context: {
        ...base,
        preheader: preheader(
          `${startedBy.name} comenzó a atender el hallazgo que reportaste en ${base.zone}`,
        ),
        startedBy: startedBy.name,
        startProcessDate: formatDateTime(
          evidence.startProcessDate,
          evidence.manufacturingPlant.timeZone,
        ),
        tiles: tileRow([
          ['Prioridad', priorityTile(evidence.priorityDays)],
          ['Plazo', deadlineTile(base.remainingDays)],
          [
            'Inicio',
            dateTile(
              evidence.startProcessDate,
              evidence.manufacturingPlant.timeZone,
            ),
          ],
        ]),
        ...photosView('Antes y avance', [
          this.evidencePhoto(evidence),
          this.processPhoto(evidence),
        ]),
      },
      attachments: [
        ...this.imageAttachments(evidence, ['imgEvidence', 'imgProcess']),
        ...LOGO_ATTACHMENTS,
      ],
    });
  }

  async sendCancel({
    cancelledBy,
    users,
    evidenceCurrent,
    plantWide,
  }: {
    cancelledBy: User;
    users: User[];
    evidenceCurrent: Evidence;
    plantWide?: boolean;
  }) {
    evidenceCurrent = this.withStoredImages(evidenceCurrent);
    const unsubscribe = this.unsubscribe(plantWide);
    const now = evidenceCurrent.updatedAt || new Date();
    const cancelledAt = formatDateTime(
      now,
      evidenceCurrent.manufacturingPlant.timeZone,
    );
    const base = this.evidenceContext(evidenceCurrent, 'cancel', {
      at: cancelledAt,
      by: cancelledBy.name,
    });

    return this.send({
      to: this.recipients(users),
      from: this.sender('hallazgo cancelado'),
      subject: this.subject(evidenceCurrent),
      template: './cancel',
      headers: unsubscribe.headers,
      context: {
        ...base,
        ...unsubscribe.context,
        preheader: preheader(
          `${cancelledBy.name} canceló el hallazgo. Ya no requiere seguimiento.`,
        ),
        cancelledByName: cancelledBy.name,
        cancelledAt,
        tiles: tileRow([
          ['Cancelado por', textTile(cancelledBy.name)],
          [
            'Cancelado',
            dateTile(now, evidenceCurrent.manufacturingPlant.timeZone),
          ],
          [
            'Registrado',
            dateTile(
              evidenceCurrent.createdAt,
              evidenceCurrent.manufacturingPlant.timeZone,
            ),
          ],
        ]),
        ...this.progressPhotos(evidenceCurrent),
      },
      attachments: [
        ...this.imageAttachments(evidenceCurrent, [
          'imgEvidence',
          'imgProcess',
        ]),
        ...LOGO_ATTACHMENTS,
      ],
    });
  }

  async sendForgotPassword(email: string, token: string, userId?: number) {
    if (this.outbox && !this.outbox.capturing) {
      return this.outbox.reset(
        () => this.sendForgotPassword(email, token, userId),
        userId,
      );
    }
    const renderedToken = this.outbox?.capturing
      ? RESET_TOKEN_PLACEHOLDER
      : token;
    return this.send({
      to: this.emailTest || email,
      from: this.sender('restablecimiento de contraseña'),
      subject: 'Restablecimiento de contraseña',
      template: './forgot-password',
      headers: { 'X-Comportarte-Reset-Token': token },
      context: {
        year: new Date().getFullYear(),
        theme: mailTheme('account', 'ComportArte · Tu cuenta'),
        // Transaccional: nunca lleva enlace de baja.
        unsubscribeUrl: '',
        title: 'Restablece tu contraseña',
        subtitle: 'Solicitud para cambiar tu contraseña',
        preheader: preheader(
          'Usa el botón para crear una nueva contraseña. El enlace vence en 5 minutos.',
        ),
        token: renderedToken,
        resetLink: `${this.FRONTEND_URL}?token=${renderedToken}`,
        tiles: tileRow([
          ['Vence en', textTile('5 minutos', 'Después pide un enlace nuevo')],
          [
            '¿No fuiste tú?',
            textTile('Ignora este correo', 'Tu contraseña no cambia'),
          ],
        ]),
      },
      attachments: LOGO_ATTACHMENTS,
    });
  }
}
