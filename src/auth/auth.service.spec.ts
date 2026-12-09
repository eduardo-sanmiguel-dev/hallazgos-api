import { HttpStatus, Logger, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import * as argon2 from 'argon2';
import { parseCookie } from 'cookie';
import jwt from 'jsonwebtoken';

import { ENV_DEVELOPMENT, ENV_PRODUCTION } from '../shared/constants/index.js';
import {
  buildManufacturingPlant,
  buildUser,
  createServiceTestingModule,
  mockProvider,
  type RepositoryMock,
  runAsUser,
  runInRequest,
} from '../../test/utils/index.js';
import { MailService } from '../mail/mail.service.js';
import { RateLimitService } from '../shared/rate-limit/rate-limit.service.js';
import { User } from '../users/entities/user.entity.js';
import { AuthService } from './auth.service.js';
import { isCurrentSession, JwtService, TOKEN_PURPOSE } from './jwt.service.js';

const SECRET = 'secreto-de-pruebas';
const THIRTY_DAYS_SECONDS = 60 * 60 * 24 * 30;
const INVALID_RESET_TOKEN =
  'El enlace para restablecer la contraseña no es válido o ya venció. Solicite uno nuevo.';
const FORGOT_PASSWORD_MESSAGE =
  'Si el correo está registrado, recibirá un enlace para restablecer su contraseña. Revise su bandeja de entrada.';

describe('AuthService', () => {
  let service: AuthService;
  let users: RepositoryMock<User>;
  let mail: jest.Mocked<MailService>;
  let rateLimit: jest.Mocked<RateLimitService>;
  let jwtService: JwtService;
  let passwordHash: string;
  // "Tabla" de usuarios: findOne busca por email o id (y activos);
  // update guarda la contraseña nueva, como haría la base.
  let table: User[];

  const setup = async (environment = ENV_PRODUCTION) => {
    const config = {
      get: (key: string) =>
        ({ environment, 'jwt.secretKey': SECRET })[key] as string,
    };
    const testing = await createServiceTestingModule(AuthService, {
      repositories: [User],
      providers: [
        JwtService,
        { provide: ConfigService, useValue: config },
        mockProvider(MailService),
        mockProvider(RateLimitService),
      ],
    });
    service = testing.service;
    users = testing.repository(User);
    mail = testing.get(MailService);
    mail.sendForgotPassword.mockResolvedValue(undefined);
    rateLimit = testing.get(RateLimitService);
    rateLimit.consume.mockResolvedValue(null);
    jwtService = testing.moduleRef.get(JwtService);

    users.findOne.mockImplementation(async ({ where }) => {
      const { email, id, isActive } = where as Partial<User>;
      return (
        table.find(
          (u) =>
            (email === undefined || u.email === email) &&
            (id === undefined || u.id === id) &&
            (isActive === undefined || u.isActive === isActive),
        ) ?? null
      );
    });
    // Solo compara los campos del criterio; `tokenVersion: () => '... + 1'`
    // (SQL) se aplica como incremento.
    users.update.mockImplementation(async (criteria, data) => {
      const where = criteria as Partial<User>;
      const user = table.find((u) =>
        Object.entries(where).every(
          ([key, value]) => u[key as keyof User] === value,
        ),
      );
      if (!user) return { affected: 0, raw: [], generatedMaps: [] };
      const { tokenVersion, ...rest } = data as Partial<User> & {
        tokenVersion?: unknown;
      };
      Object.assign(user, rest);
      if (typeof tokenVersion === 'function') {
        // La expresión SQL que TypeORM manda tal cual a la base.
        expect((tokenVersion as () => string)()).toBe('"tokenVersion" + 1');
        user.tokenVersion = (user.tokenVersion ?? 0) + 1;
      }
      return { affected: 1, raw: [], generatedMaps: [] };
    });
  };

  const person = (overrides: Partial<User> = {}) =>
    buildUser({
      id: 7,
      email: 'persona@hallazgos.test',
      password: passwordHash,
      manufacturingPlants: [buildManufacturingPlant()],
      ...overrides,
    });

  const tokenFromCookie = (cookie: string) => parseCookie(cookie).token;
  const currentHashOf = (id: number) => table.find((u) => u.id === id).password;

  beforeAll(async () => {
    passwordHash = await argon2.hash('Clave-correcta-1');
  });

  beforeEach(async () => {
    table = [person(), person({ id: 8, email: 'otra@hallazgos.test' })];
    await setup();
  });

  describe('login', () => {
    // La cookie de sesión va al final; antes, en producción, la que borra la
    // anterior (con Domain).
    const loginCookies = (email: string, password: string) =>
      service.login({ email, password });
    const login = async (email: string, password: string) =>
      (await loginCookies(email, password)).at(-1);

    it('devuelve una cookie con un token de sesión del usuario', async () => {
      const cookie = await login('persona@hallazgos.test', 'Clave-correcta-1');

      const payload = jwtService.verify(tokenFromCookie(cookie));
      expect(payload.userId).toBe(7);
      expect(payload.purpose).toBe(TOKEN_PURPOSE.session);
    });

    it('el token lleva la versión de sesión vigente del usuario', async () => {
      table = [person({ tokenVersion: 3 })];

      const cookie = await login('persona@hallazgos.test', 'Clave-correcta-1');

      expect(jwtService.verify(tokenFromCookie(cookie)).tv).toBe(3);
    });

    it('la cookie de sesión dura 30 días, igual que el token', async () => {
      const cookie = await login('persona@hallazgos.test', 'Clave-correcta-1');

      expect(cookie).toContain(`Max-Age=${THIRTY_DAYS_SECONDS};`);
    });

    it('en producción la cookie es segura, SameSite=Strict (anti-CSRF) y solo del host del API', async () => {
      const cookie = await login('persona@hallazgos.test', 'Clave-correcta-1');

      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('Secure');
      expect(cookie).toContain('SameSite=Strict');
      // Sin Domain: no viaja a otros subdominios (logs.comportarte.com...).
      expect(cookie).not.toContain('Domain=');
      expect(cookie).toContain('Path=/');
      // Texto exacto (atributos y orden): el front depende de esta cookie.
      expect(cookie.replace(/^token=[^;]+/, 'token=<jwt>')).toBe(
        'token=<jwt>; Max-Age=2592000; Path=/; HttpOnly; Secure; SameSite=Strict',
      );
    });

    it('al iniciar sesión borra la cookie anterior con Domain=comportarte.com', async () => {
      const cookies = await loginCookies(
        'persona@hallazgos.test',
        'Clave-correcta-1',
      );

      expect(cookies).toHaveLength(2);
      expect(cookies[0]).toBe(
        'token=; Max-Age=0; Domain=comportarte.com; Path=/; HttpOnly; Secure; SameSite=Strict',
      );
    });

    it('en desarrollo la cookie no es segura y es solo del host', async () => {
      await setup(ENV_DEVELOPMENT);

      const cookie = await login('persona@hallazgos.test', 'Clave-correcta-1');

      expect(cookie).toContain('HttpOnly');
      expect(cookie).not.toContain('Secure');
      expect(cookie).toContain('SameSite=Strict');
      expect(cookie).not.toContain('Domain=');
      expect(cookie.replace(/^token=[^;]+/, 'token=<jwt>')).toBe(
        'token=<jwt>; Max-Age=2592000; Path=/; HttpOnly; SameSite=Strict',
      );
      // En desarrollo no se borra una anterior: con Domain=localhost el
      // navegador la reemplaza sola (borrarla borraría también la nueva).
      expect(
        await loginCookies('persona@hallazgos.test', 'Clave-correcta-1'),
      ).toHaveLength(1);
    });

    it('responde el mismo 401 si el correo no existe que si la contraseña es incorrecta', async () => {
      await expect(
        login('nadie@hallazgos.test', 'Clave-correcta-1'),
      ).rejects.toThrow(new UnauthorizedException('Credenciales no válidas'));
      await expect(
        login('persona@hallazgos.test', 'Clave-incorrecta'),
      ).rejects.toThrow(new UnauthorizedException('Credenciales no válidas'));
    });

    it('si la verificación de relleno falla (correo inexistente) responde el mismo 401', async () => {
      // argon2 rechaza una contraseña que no es texto: el error se ignora.
      await expect(
        service.login({
          email: 'nadie@hallazgos.test',
          password: undefined as never,
        }),
      ).rejects.toThrow(new UnauthorizedException('Credenciales no válidas'));
    });

    it('un usuario inactivo no puede iniciar sesión (mismo 401 genérico)', async () => {
      table = [person({ isActive: false })];

      await expect(
        login('persona@hallazgos.test', 'Clave-correcta-1'),
      ).rejects.toThrow(new UnauthorizedException('Credenciales no válidas'));
    });

    it('con la contraseña correcta avisa si el usuario no tiene plantas', async () => {
      table = [person({ manufacturingPlants: [] })];

      await expect(
        login('persona@hallazgos.test', 'Clave-correcta-1'),
      ).rejects.toThrow(
        new UnauthorizedException('Usuario no tiene plantas asignadas'),
      );
    });

    it('cuenta los inicios de sesión de la cuenta por día de México', async () => {
      await login('persona@hallazgos.test', 'Clave-correcta-1');

      expect(rateLimit.consume).toHaveBeenCalledWith('login', 7, [
        { limit: 10, windowSeconds: 86_400, offsetSeconds: -21_600 },
      ]);
    });

    it('pasado el máximo del día responde 429 con su código y no da sesión', async () => {
      rateLimit.consume.mockResolvedValue({
        rule: { limit: 10, windowSeconds: 86_400 },
        count: 11,
        retryAfter: 3600,
      });

      const error = await login('persona@hallazgos.test', 'Clave-correcta-1')
        .then(() => null)
        .catch((e) => e);

      expect(error.getStatus()).toBe(HttpStatus.TOO_MANY_REQUESTS);
      expect(error.getResponse()).toEqual({
        code: 'TOO_MANY_REQUESTS',
        message: expect.stringContaining('máximo de inicios de sesión'),
      });
    });

    it('los intentos fallidos no cuentan (nadie puede bloquear una cuenta ajena)', async () => {
      await expect(
        login('persona@hallazgos.test', 'Clave-incorrecta'),
      ).rejects.toThrow(UnauthorizedException);
      table = [person({ manufacturingPlants: [] })];
      await expect(
        login('persona@hallazgos.test', 'Clave-correcta-1'),
      ).rejects.toThrow(UnauthorizedException);

      expect(rateLimit.consume).not.toHaveBeenCalled();
    });

    it('sin la contraseña correcta no revela que al usuario le faltan plantas', async () => {
      table = [person({ manufacturingPlants: [] })];

      await expect(
        login('persona@hallazgos.test', 'Clave-incorrecta'),
      ).rejects.toThrow(new UnauthorizedException('Credenciales no válidas'));
    });
  });

  describe('loginRestorePassword', () => {
    const resetTokenFor = (id: number) =>
      jwtService.createResetToken(id, currentHashOf(id));
    const restore = async (token: string, email = 'persona@hallazgos.test') =>
      (
        await service.loginRestorePassword({
          email,
          password: 'Nueva-clave-2',
          token,
        })
      ).at(-1);

    it('con el token del correo guarda la nueva contraseña (hasheada) e inicia sesión', async () => {
      const cookie = await restore(resetTokenFor(7));

      const saved = currentHashOf(7);
      expect(saved).not.toBe('Nueva-clave-2');
      await expect(argon2.verify(saved, 'Nueva-clave-2')).resolves.toBe(true);
      expect(jwtService.verify(tokenFromCookie(cookie)).userId).toBe(7);
    });

    it('cierra las demás sesiones: sube la versión y la nueva sesión ya trae la nueva', async () => {
      const previous = jwtService.verify(jwtService.create(7, 0));

      const cookie = await restore(resetTokenFor(7));

      const user = table.find((u) => u.id === 7);
      expect(user.tokenVersion).toBe(1);
      expect(isCurrentSession(previous, user)).toBe(false);
      const current = jwtService.verify(tokenFromCookie(cookie));
      expect(current.tv).toBe(1);
      expect(isCurrentSession(current, user)).toBe(true);
    });

    it('solo una solicitud simultánea puede usar el mismo token de recuperación', async () => {
      const token = resetTokenFor(7);
      const results = await Promise.allSettled([
        restore(token),
        restore(token),
      ]);
      expect(
        results.filter((result) => result.status === 'fulfilled'),
      ).toHaveLength(1);
      const rejected = results.find(
        (result) => result.status === 'rejected',
      ) as PromiseRejectedResult;
      expect(rejected.reason).toBeInstanceOf(UnauthorizedException);
      expect(users.update).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          isActive: true,
          password: passwordHash,
        }),
        expect.any(Object),
      );
    });

    it('no emite sesión si falla la escritura de la nueva contraseña', async () => {
      const create = jest.spyOn(jwtService, 'create');
      users.update.mockRejectedValueOnce(new Error('escritura fallida'));
      await expect(restore(resetTokenFor(7))).rejects.toThrow(
        'escritura fallida',
      );
      expect(create).not.toHaveBeenCalled();
      expect(currentHashOf(7)).toBe(passwordHash);
    });

    it('el correo se compara sin importar mayúsculas ni espacios', async () => {
      await expect(
        restore(resetTokenFor(7), '  Persona@Hallazgos.TEST '),
      ).resolves.toContain('token=');
    });

    it('debe exigir un token de recuperación válido para cambiar la contraseña', async () => {
      await expect(restore(undefined)).rejects.toThrow(
        new UnauthorizedException(INVALID_RESET_TOKEN),
      );
      await expect(restore('no-es-un-jwt')).rejects.toBeInstanceOf(
        UnauthorizedException,
      );
      expect(users.update).not.toHaveBeenCalled();
    });

    it('un token ya usado no sirve otra vez (la contraseña cambió)', async () => {
      const token = resetTokenFor(7);
      await restore(token);
      users.update.mockClear();

      await expect(restore(token)).rejects.toThrow(
        new UnauthorizedException(INVALID_RESET_TOKEN),
      );
      expect(users.update).not.toHaveBeenCalled();
    });

    it('el token de otro usuario no sirve para cambiar la contraseña de este correo', async () => {
      await expect(
        restore(resetTokenFor(8), 'persona@hallazgos.test'),
      ).rejects.toThrow(new UnauthorizedException(INVALID_RESET_TOKEN));
      expect(users.update).not.toHaveBeenCalled();
      await expect(
        argon2.verify(currentHashOf(7), 'Clave-correcta-1'),
      ).resolves.toBe(true);
    });

    it('un token vencido no sirve', async () => {
      const { pwd } = jwt.decode(resetTokenFor(7)) as jwt.JwtPayload;
      const expired = jwt.sign(
        { userId: 7, purpose: TOKEN_PURPOSE.reset, pwd },
        SECRET,
        { algorithm: 'HS256', expiresIn: -10 },
      );

      await expect(restore(expired)).rejects.toThrow(
        new UnauthorizedException(INVALID_RESET_TOKEN),
      );
      expect(users.update).not.toHaveBeenCalled();
    });

    it('un token de sesión no sirve como token de recuperación', async () => {
      await expect(restore(jwtService.create(7))).rejects.toThrow(
        new UnauthorizedException(INVALID_RESET_TOKEN),
      );
      expect(users.update).not.toHaveBeenCalled();
    });

    it('no cambia nada si el usuario del token ya no está activo', async () => {
      const token = resetTokenFor(7);
      table[0].isActive = false;

      await expect(restore(token)).rejects.toThrow(
        new UnauthorizedException(INVALID_RESET_TOKEN),
      );
      expect(users.update).not.toHaveBeenCalled();
    });

    it('no cambia nada si el usuario no tiene plantas', async () => {
      table[0].manufacturingPlants = [];

      await expect(restore(resetTokenFor(7))).rejects.toThrow(
        new UnauthorizedException('Usuario no tiene plantas asignadas'),
      );
      expect(users.update).not.toHaveBeenCalled();
    });
  });

  describe('logout', () => {
    it('borra la cookie (vacía y vencida) y también la anterior con Domain', async () => {
      const [cookie, legacy] = await service.logout();

      expect(tokenFromCookie(cookie)).toBe('');
      expect(cookie).toBe(
        'token=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict',
      );
      expect(legacy).toBe(
        'token=; Max-Age=0; Domain=comportarte.com; Path=/; HttpOnly; Secure; SameSite=Strict',
      );
    });
  });

  describe('logoutAll', () => {
    it('sube la versión de sesión del usuario actual y devuelve la cookie vacía', async () => {
      const previous = jwtService.verify(jwtService.create(7, 0));

      const cookie = await runAsUser(table[0], () => service.logoutAll());

      expect(users.update).toHaveBeenCalledWith({ id: 7 }, expect.any(Object));
      expect(table[0].tokenVersion).toBe(1);
      expect(isCurrentSession(previous, table[0])).toBe(false);
      // No toca a otros usuarios.
      expect(table[1].tokenVersion ?? 0).toBe(0);
      expect(cookie).toEqual([
        'token=; Max-Age=0; Path=/; HttpOnly; Secure; SameSite=Strict',
        'token=; Max-Age=0; Domain=comportarte.com; Path=/; HttpOnly; Secure; SameSite=Strict',
      ]);
    });
  });

  describe('forgotPassword', () => {
    it('envía al correo del usuario un token de recuperación válido por 5 minutos', async () => {
      const result = await service.forgotPassword('persona@hallazgos.test');

      expect(result).toEqual({ message: FORGOT_PASSWORD_MESSAGE });
      expect(mail.sendForgotPassword).toHaveBeenCalledWith(
        'persona@hallazgos.test',
        expect.any(String),
        7,
      );
      const [, token] = mail.sendForgotPassword.mock.calls[0];
      const payload = jwtService.verifyResetToken(token, currentHashOf(7));
      expect(payload.userId).toBe(7);
      expect(payload.exp - payload.iat).toBe(5 * 60);
    });

    it('en desarrollo envía el correo a la cuenta de pruebas', async () => {
      await setup(ENV_DEVELOPMENT);

      await service.forgotPassword('persona@hallazgos.test');

      expect(mail.sendForgotPassword).toHaveBeenCalledWith(
        'eduardo-266@hotmail.com',
        expect.any(String),
        7,
      );
    });

    it.each([null, undefined, '', '   ', 7])(
      'sin un correo válido (%p) no consulta ni toca ninguna cuenta',
      async (email) => {
        // El mock, como TypeORM, ignora un email undefined y devolvería un
        // usuario cualquiera: antes así se cancelaban sus restablecimientos.
        await expect(service.forgotPassword(email as never)).resolves.toEqual({
          message: FORGOT_PASSWORD_MESSAGE,
        });
        expect(users.findOne).not.toHaveBeenCalled();
        expect(mail.sendForgotPassword).not.toHaveBeenCalled();
      },
    );

    it('envía al correo guardado de la cuenta, no al texto que llegó', async () => {
      users.findOne.mockResolvedValueOnce({
        id: 7,
        email: 'persona@hallazgos.test',
        password: currentHashOf(7),
      } as User);

      await service.forgotPassword('PERSONA@hallazgos.test');

      expect(mail.sendForgotPassword).toHaveBeenCalledWith(
        'persona@hallazgos.test',
        expect.any(String),
        7,
      );
    });

    it('responde lo mismo si el correo no existe, sin enviar nada', async () => {
      await expect(
        service.forgotPassword('nadie@hallazgos.test'),
      ).resolves.toEqual({ message: FORGOT_PASSWORD_MESSAGE });
      expect(mail.sendForgotPassword).not.toHaveBeenCalled();
    });

    it('si el correo no se puede enviar responde lo mismo y lo deja en el log', async () => {
      const logError = jest
        .spyOn(Logger.prototype, 'error')
        .mockImplementation();
      mail.sendForgotPassword.mockRejectedValue(new Error('SMTP caído'));

      await expect(
        service.forgotPassword('persona@hallazgos.test'),
      ).resolves.toEqual({ message: FORGOT_PASSWORD_MESSAGE });
      expect(logError).toHaveBeenCalledWith(
        expect.stringContaining('SMTP caído'),
      );
      logError.mockRestore();
    });
  });

  describe('checkToken', () => {
    const withAuthorization = <T>(authorization: string, fn: () => T) =>
      runInRequest({ headers: { authorization } }, fn);

    it('acepta un token de sesión vigente en el header Authorization', async () => {
      await expect(
        withAuthorization(`Bearer ${jwtService.create(7)}`, () =>
          service.checkToken(),
        ),
      ).resolves.toEqual({ message: 'Token válido.' });
    });

    it.each([
      ['inválido', 'Bearer no-es-un-jwt'],
      ['firmado con otra clave', `Bearer ${jwt.sign({ userId: 7 }, 'otra')}`],
      ['sin "Bearer"', 'abc'],
    ])(
      'debe lanzar UnauthorizedException con un token %s',
      async (_c, header) => {
        await expect(
          withAuthorization(header, () => service.checkToken()),
        ).rejects.toThrow(new UnauthorizedException('Token no válido'));
      },
    );

    it('rechaza un token revocado (versión de sesión anterior)', async () => {
      table[0].tokenVersion = 1;

      await expect(
        withAuthorization(`Bearer ${jwtService.create(7, 0)}`, () =>
          service.checkToken(),
        ),
      ).rejects.toThrow(new UnauthorizedException('Token no válido'));
    });

    it('rechaza el token de un usuario inactivo', async () => {
      table[0].isActive = false;

      await expect(
        withAuthorization(`Bearer ${jwtService.create(7)}`, () =>
          service.checkToken(),
        ),
      ).rejects.toThrow(new UnauthorizedException('Token no válido'));
    });

    it('un token de recuperación no sirve como sesión', async () => {
      const reset = jwtService.createResetToken(7, currentHashOf(7));

      await expect(
        withAuthorization(`Bearer ${reset}`, () => service.checkToken()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('debe lanzar UnauthorizedException si no llega el header Authorization', async () => {
      await expect(
        runInRequest({ headers: {} }, () => service.checkToken()),
      ).rejects.toThrow(new UnauthorizedException('Token no válido'));
    });
  });

  describe('checkTokenRestorePassword', () => {
    it('acepta un token de recuperación vigente y sin usar', async () => {
      const token = jwtService.createResetToken(7, currentHashOf(7));

      await expect(service.checkTokenRestorePassword(token)).resolves.toEqual({
        message: 'Token de restablecimiento de contraseña válido.',
      });
    });

    it('debe rechazar un token de sesión normal', async () => {
      await expect(
        service.checkTokenRestorePassword(jwtService.create(7)),
      ).rejects.toThrow(new UnauthorizedException(INVALID_RESET_TOKEN));
    });

    it('debe rechazar un token ya usado (la contraseña cambió)', async () => {
      const token = jwtService.createResetToken(7, currentHashOf(7));
      table[0].password = await argon2.hash('Otra-clave-3');

      await expect(
        service.checkTokenRestorePassword(token),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('debe rechazar un token vencido', async () => {
      const expired = jwt.sign(
        { userId: 7, purpose: TOKEN_PURPOSE.reset, pwd: 'x' },
        SECRET,
        { algorithm: 'HS256', expiresIn: -10 },
      );

      await expect(
        service.checkTokenRestorePassword(expired),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });

    it('debe rechazar si no llega token', async () => {
      await expect(
        service.checkTokenRestorePassword(undefined),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });
});
