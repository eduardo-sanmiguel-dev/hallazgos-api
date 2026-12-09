import {
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { RequestContextService } from '../shared/services/request-context.service.js';

import { stringifySetCookie } from 'cookie';
import { Repository } from 'typeorm';
import * as argon2 from 'argon2';

import { ENV_DEVELOPMENT, ENV_PRODUCTION } from '../shared/constants/index.js';
import { User } from '../users/entities/user.entity.js';
import { LoginAuthDto } from './dto/login-auth.dto.js';
import { RestorePasswordDto } from './dto/restore-password.dto.js';
import {
  isCurrentSession,
  JwtService,
  type JwtPayload,
} from './jwt.service.js';
import { MailService } from '../mail/mail.service.js';
import { apiError, ERROR_CODES } from '../shared/errors/error-codes.js';
import {
  MEXICO_DAY,
  RateLimitService,
} from '../shared/rate-limit/rate-limit.service.js';

// Vida de la cookie de sesión, en SEGUNDOS (como espera `cookie.serialize`);
// igual que la del token de sesión.
const SESSION_COOKIE_MAX_AGE = 60 * 60 * 24 * 30;

// Mismo mensaje exista o no el correo: no revela qué cuentas existen.
const INVALID_CREDENTIALS = 'Credenciales no válidas';
const LOGINS_PER_DAY = 10;
const TOO_MANY_LOGINS =
  'Llegaste al máximo de inicios de sesión de hoy. Si ya tienes ComportArte abierto, sigue usándolo; si no, intenta mañana o avisa al administrador.';
const FORGOT_PASSWORD_MESSAGE =
  'Si el correo está registrado, recibirá un enlace para restablecer su contraseña. Revise su bandeja de entrada.';
const INVALID_RESET_TOKEN =
  'El enlace para restablecer la contraseña no es válido o ya venció. Solicite uno nuevo.';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  nameCookie: string;
  environment: string;
  // Hash de relleno: si el correo no existe se verifica igual contra él, para
  // que el tiempo de respuesta no delate qué cuentas existen.
  private dummyHash: Promise<string>;

  constructor(
    @InjectRepository(User)
    private readonly userRepository: Repository<User>,
    private readonly jwtService: JwtService,
    private readonly requestContext: RequestContextService,
    private readonly configService: ConfigService,
    private readonly mailService: MailService,
    private readonly rateLimit: RateLimitService,
  ) {
    this.environment = this.configService.get<string>('environment');
    this.nameCookie = 'token';
  }

  get optsSerialize() {
    return {
      httpOnly: true,
      secure: this.environment === ENV_PRODUCTION,
      // Strict: el navegador no la manda en nada que empiece en otro sitio
      // (formularios, imágenes ni enlaces), la primera capa contra CSRF. El
      // UI (comportarte.com) y el API (api.comportarte.com) son el mismo
      // sitio: sus llamadas la llevan siempre. Antes era Lax (se mandaba al
      // seguir un enlace desde otro sitio) y antes None. Demás capas:
      // OriginMiddleware.
      sameSite: 'strict',
      path: '/',
      // Sin Domain: el navegador la manda solo al host del API
      // (api.comportarte.com). Antes llevaba Domain=comportarte.com y viajaba a
      // todos los subdominios (también a logs.comportarte.com con la telemetría).
    } as const;
  }

  /**
   * Borra la cookie anterior de producción (Domain=comportarte.com). Mientras
   * exista un navegador con ella (dura hasta 30 días), cada inicio y cierre de
   * sesión la elimina; si no, al cerrar sesión se borraría solo la nueva y la
   * anterior seguiría abriendo la sesión. En desarrollo no se emite: el
   * navegador trata Domain=localhost como la cookie del host y la nueva la
   * reemplaza sola (borrarla ahí también borraría la nueva).
   * TODO(2027-01-15): quitar cuando ya no quede ninguna (30 días tras el deploy).
   */
  private get clearLegacyCookies(): string[] {
    if (this.environment !== ENV_PRODUCTION) return [];
    return [
      stringifySetCookie({
        name: this.nameCookie,
        value: '',
        ...this.optsSerialize,
        domain: 'comportarte.com',
        maxAge: 0,
      }),
    ];
  }

  /**
   * Primero se borra la anterior y al final va la cookie de sesión nueva: si
   * el navegador las considerara la misma, gana la nueva. El controller lee el
   * token de la última.
   */
  private sessionCookie(userId: number, tokenVersion: number): string[] {
    return [
      ...this.clearLegacyCookies,
      stringifySetCookie({
        name: this.nameCookie,
        value: this.jwtService.create(userId, tokenVersion),
        ...this.optsSerialize,
        maxAge: SESSION_COOKIE_MAX_AGE,
      }),
    ];
  }

  private findActiveUser(where: { email?: string; id?: number }) {
    return this.userRepository.findOne({
      where: { ...where, isActive: true },
      relations: ['manufacturingPlants'],
      select: { id: true, email: true, password: true, tokenVersion: true },
    });
  }

  async login(loginAuthDto: LoginAuthDto): Promise<string[]> {
    const { email, password } = loginAuthDto;

    const user = await this.findActiveUser({ email });

    if (!user) {
      this.dummyHash ??= argon2.hash('contraseña-de-relleno');
      await argon2.verify(await this.dummyHash, password).catch(() => false);
      throw new UnauthorizedException(
        apiError(INVALID_CREDENTIALS, ERROR_CODES.invalidCredentials),
      );
    }

    if (!(await argon2.verify(user.password, password))) {
      throw new UnauthorizedException(
        apiError(INVALID_CREDENTIALS, ERROR_CODES.invalidCredentials),
      );
    }

    // Después de validar la contraseña: solo quien la conoce sabe si a la
    // cuenta le faltan plantas.
    if (!user.manufacturingPlants.length)
      throw new UnauthorizedException('Usuario no tiene plantas asignadas');

    // Una persona inicia sesión 1 a 3 veces al día (la sesión dura días); un
    // script que lo hacía en cada vuelta, 23. Cuenta solo los que entrarían:
    // con intentos fallidos cualquiera podría bloquear una cuenta ajena.
    if (
      await this.rateLimit.consume('login', user.id, [
        { limit: LOGINS_PER_DAY, ...MEXICO_DAY },
      ])
    )
      throw new HttpException(
        apiError(TOO_MANY_LOGINS, ERROR_CODES.tooManyRequests),
        HttpStatus.TOO_MANY_REQUESTS,
      );

    return this.sessionCookie(user.id, user.tokenVersion ?? 0);
  }

  /**
   * Cambia la contraseña con el token del correo de recuperación. El token
   * debe ser de recuperación, estar vigente, ser del usuario del correo y no
   * haberse usado (deja de servir en cuanto cambia la contraseña).
   */
  async loginRestorePassword(
    restorePasswordDto: RestorePasswordDto,
  ): Promise<string[]> {
    const { email, password, token } = restorePasswordDto;

    const user = await this.userFromResetToken(token);

    if (
      !email ||
      user.email.trim().toLowerCase() !== email.trim().toLowerCase()
    ) {
      throw new UnauthorizedException(INVALID_RESET_TOKEN);
    }

    if (!user.manufacturingPlants.length)
      throw new UnauthorizedException('Usuario no tiene plantas asignadas');

    const previousHash = user.password;
    const nextHash = await argon2.hash(password);
    const nextTokenVersion = (user.tokenVersion ?? 0) + 1;
    // Subir la versión cierra las demás sesiones: quien tuviera la contraseña
    // anterior (o un token robado) queda fuera.
    const { affected } = await this.userRepository.update(
      { id: user.id, password: previousHash, isActive: true },
      { password: nextHash, tokenVersion: () => '"tokenVersion" + 1' },
    );
    if (affected !== 1) throw new UnauthorizedException(INVALID_RESET_TOKEN);

    this.logger.log(`Contraseña restablecida para el usuario ${user.id}`);

    return this.sessionCookie(user.id, nextTokenVersion);
  }

  async logout(): Promise<string[]> {
    // Se borra la cookie (valor vacío y maxAge 0), también la anterior.
    return [
      stringifySetCookie({
        name: this.nameCookie,
        value: '',
        ...this.optsSerialize,
        maxAge: 0,
      }),
      ...this.clearLegacyCookies,
    ];
  }

  /**
   * Cierra la sesión del usuario actual en todos los dispositivos: sube su
   * versión de sesión, así que todos sus tokens (incluido el de esta
   * petición) dejan de servir. Devuelve la cookie vacía, como logout.
   */
  async logoutAll(): Promise<string[]> {
    const userId = this.requestContext.userId;
    await this.userRepository.update(
      { id: userId },
      { tokenVersion: () => '"tokenVersion" + 1' },
    );
    this.logger.log(
      `Sesiones cerradas en todos los dispositivos del usuario ${userId}`,
    );
    return this.logout();
  }

  async forgotPassword(email: string): Promise<{
    message: string;
  }> {
    // Sin correo no se consulta: TypeORM ignora una condición null o
    // undefined y devolvería un usuario activo cualquiera.
    if (typeof email !== 'string' || !email.trim()) {
      return { message: FORGOT_PASSWORD_MESSAGE };
    }

    const user = await this.userRepository.findOne({
      where: { email, isActive: true },
      select: { id: true, email: true, password: true },
    });

    // Misma respuesta exista o no la cuenta.
    if (!user) return { message: FORGOT_PASSWORD_MESSAGE };

    const token = this.jwtService.createResetToken(user.id, user.password);

    // Al correo guardado de la cuenta, no al texto que llegó en la petición.
    const recipient =
      this.environment === ENV_DEVELOPMENT
        ? 'eduardo-266@hotmail.com'
        : user.email;

    // Un fallo del correo tampoco cambia la respuesta (delataría la cuenta);
    // queda en el log.
    await this.mailService
      .sendForgotPassword(recipient, token, user.id)
      .catch((error) => {
        this.logger.error(
          `No se pudo enviar el correo de recuperación al usuario ${user.id}: ${error?.message}`,
        );
      });

    return { message: FORGOT_PASSWORD_MESSAGE };
  }

  async checkToken(): Promise<{
    message: string;
  }> {
    const authorization = this.requestContext.request.headers['authorization'];
    const token = `${authorization ?? ''}`.split(' ')[1];

    if (!token) throw new UnauthorizedException('Token no válido');

    let payload: JwtPayload;
    try {
      payload = this.jwtService.verify(token);
    } catch {
      throw new UnauthorizedException('Token no válido');
    }

    // Igual que JwtMiddleware: usuario activo y sesión no revocada.
    const user = await this.findActiveUser({ id: payload.userId });
    if (!user || !isCurrentSession(payload, user)) {
      throw new UnauthorizedException('Token no válido');
    }
    return { message: 'Token válido.' };
  }

  async checkTokenRestorePassword(token: string): Promise<{
    message: string;
  }> {
    await this.userFromResetToken(token);
    return { message: 'Token de restablecimiento de contraseña válido.' };
  }

  /** Usuario activo dueño de un token de recuperación válido y sin usar. */
  private async userFromResetToken(token: string): Promise<User> {
    let userId: number;
    try {
      userId = this.jwtService.decodeResetToken(token).userId;
    } catch {
      throw new UnauthorizedException(INVALID_RESET_TOKEN);
    }

    const user = await this.findActiveUser({ id: userId });

    try {
      if (!user) throw new Error('Usuario no encontrado o inactivo');
      this.jwtService.verifyResetToken(token, user.password);
    } catch {
      throw new UnauthorizedException(INVALID_RESET_TOKEN);
    }

    return user;
  }
}
