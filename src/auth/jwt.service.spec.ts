import type { ConfigService } from '@nestjs/config';

import jwt from 'jsonwebtoken';

import { expireTime } from '../shared/utils/index.js';
import { isCurrentSession, JwtService, TOKEN_PURPOSE } from './jwt.service.js';

describe('JwtService', () => {
  const secret = 'test-secret';
  const service = new JwtService({
    get: () => secret,
  } as unknown as ConfigService);
  const now = () => Math.floor(Date.now() / 1000);

  describe('tokens de sesión', () => {
    it('vencen en 30 días (duración relativa)', () => {
      const { exp } = jwt.decode(service.create(1)) as jwt.JwtPayload;

      expect(exp - now()).toBeGreaterThanOrEqual(expireTime - 5);
      expect(exp - now()).toBeLessThanOrEqual(expireTime + 5);
    });

    it('se verifican y devuelven el userId', () => {
      expect(service.verify(service.create(42)).userId).toBe(42);
    });

    it('llevan la versión de sesión (0 si no se indica)', () => {
      expect(service.verify(service.create(42, 3)).tv).toBe(3);
      expect(service.verify(service.create(42)).tv).toBe(0);
    });

    it('rechaza los tokens anteriores al 2026-10-19 (sin `purpose` ni versión, vigentes por décadas)', () => {
      // Así se firmaban: expiresIn recibía un timestamp absoluto.
      const legacy = jwt.sign({ userId: 5 }, secret, {
        algorithm: 'HS256',
        expiresIn: now() + expireTime,
      });

      expect(() => service.verify(legacy)).toThrow('El token no es de sesión');
    });

    it('rechaza un token sin `purpose` aunque venza pronto', () => {
      const token = jwt.sign({ userId: 5, tv: 0 }, secret, {
        algorithm: 'HS256',
        expiresIn: 60,
      });

      expect(() => service.verify(token)).toThrow('El token no es de sesión');
    });

    it.each([undefined, null, -1, 1.5, '0'])(
      'rechaza un token de sesión sin versión válida: %s',
      (tv) => {
        const token = jwt.sign({ userId: 5, purpose: 'session', tv }, secret, {
          algorithm: 'HS256',
          expiresIn: 60,
        });

        expect(() => service.verify(token)).toThrow(
          'El token no trae versión de sesión',
        );
      },
    );

    it('rechaza un token de sesión bien firmado que dura más de 30 días', () => {
      const token = jwt.sign({ userId: 5, purpose: 'session', tv: 0 }, secret, {
        algorithm: 'HS256',
        expiresIn: expireTime + 1,
      });

      expect(() => service.verify(token)).toThrow(
        'El token dura más que una sesión',
      );
    });

    it.each([
      ['que no vence', { algorithm: 'HS256' as const }],
      [
        'sin fecha de emisión',
        { algorithm: 'HS256' as const, expiresIn: 60, noTimestamp: true },
      ],
    ])('rechaza un token de sesión %s', (_case, options) => {
      const token = jwt.sign(
        { userId: 5, purpose: 'session', tv: 0 },
        secret,
        options,
      );

      expect(() => service.verify(token)).toThrow(
        'El token dura más que una sesión',
      );
    });

    it('no se acepta un token de recuperación como sesión', () => {
      const reset = service.createResetToken(1, 'hash-actual');

      expect(() => service.verify(reset)).toThrow(jwt.JsonWebTokenError);
    });

    it('rechaza tokens firmados con otro algoritmo', () => {
      const token = jwt.sign({ userId: 1 }, secret, { algorithm: 'HS512' });

      expect(() => service.verify(token)).toThrow();
    });

    it('rechaza un token vencido', () => {
      const expired = jwt.sign({ userId: 1 }, secret, {
        algorithm: 'HS256',
        expiresIn: -10,
      });

      expect(() => service.verify(expired)).toThrow(jwt.TokenExpiredError);
    });
  });

  it.each([undefined, 0, -1, 1.5, '7'])(
    'rechaza un userId no válido: %s',
    (userId) => {
      const token = jwt.sign({ userId, purpose: 'session' }, secret, {
        algorithm: 'HS256',
      });
      expect(() => service.verify(token)).toThrow();
    },
  );

  it.each(['', null, false, 'otro'])(
    'rechaza un propósito de sesión explícito no válido: %s',
    (purpose) => {
      const token = jwt.sign({ userId: 7, purpose }, secret, {
        algorithm: 'HS256',
      });
      expect(() => service.verify(token)).toThrow();
    },
  );

  describe('isCurrentSession', () => {
    it('vigente solo si la versión del token es la del usuario', () => {
      expect(isCurrentSession({ tv: 2 }, { tokenVersion: 2 })).toBe(true);
      expect(isCurrentSession({ tv: 1 }, { tokenVersion: 2 })).toBe(false);
      expect(isCurrentSession({ tv: 3 }, { tokenVersion: 2 })).toBe(false);
    });

    it('un token sin versión nunca es vigente', () => {
      expect(isCurrentSession({}, { tokenVersion: 0 })).toBe(false);
      expect(isCurrentSession({}, { tokenVersion: 1 })).toBe(false);
    });

    it('un usuario sin tokenVersion cuenta como versión 0', () => {
      expect(isCurrentSession({ tv: 0 }, {})).toBe(true);
    });
  });

  describe('tokens de recuperación', () => {
    it('vencen en 5 minutos (ni más ni menos)', () => {
      const { exp } = jwt.decode(
        service.createResetToken(1, 'hash-actual'),
      ) as jwt.JwtPayload;

      expect(exp - now()).toBeGreaterThanOrEqual(5 * 60 - 5);
      expect(exp - now()).toBeLessThanOrEqual(5 * 60 + 5);
    });

    it('llevan propósito "reset" y no exponen el hash de la contraseña', () => {
      const token = service.createResetToken(1, '$argon2id$hash-secreto');
      const payload = jwt.decode(token) as jwt.JwtPayload;

      expect(payload.purpose).toBe(TOKEN_PURPOSE.reset);
      expect(token).not.toContain('hash-secreto');
      expect(JSON.stringify(payload)).not.toContain('hash-secreto');
    });

    it('son válidos mientras la contraseña no cambie', () => {
      const token = service.createResetToken(3, 'hash-actual');

      expect(service.verifyResetToken(token, 'hash-actual').userId).toBe(3);
    });

    it('sin hash de contraseña se firma con huella de texto vacío', () => {
      const token = service.createResetToken(3, undefined as never);

      expect(service.verifyResetToken(token, undefined as never).userId).toBe(
        3,
      );
      expect(() => service.verifyResetToken(token, 'hash-actual')).toThrow(
        jwt.JsonWebTokenError,
      );
    });

    it('dejan de servir en cuanto cambia la contraseña (un solo uso)', () => {
      const token = service.createResetToken(3, 'hash-actual');

      expect(() => service.verifyResetToken(token, 'hash-nuevo')).toThrow(
        jwt.JsonWebTokenError,
      );
    });

    it('no se acepta un token de sesión como token de recuperación', () => {
      const session = service.create(3);

      expect(() => service.decodeResetToken(session)).toThrow(
        jwt.JsonWebTokenError,
      );
    });

    it('no se acepta un token sin propósito (formato anterior)', () => {
      const legacy = jwt.sign({ userId: 3 }, secret, {
        algorithm: 'HS256',
        expiresIn: 60,
      });

      expect(() => service.decodeResetToken(legacy)).toThrow(
        jwt.JsonWebTokenError,
      );
    });

    it.each([
      ['sin huella', { userId: 3, purpose: 'reset' }],
      ['con la huella alterada', { userId: 3, purpose: 'reset', pwd: 'abc' }],
    ])('rechaza un token de recuperación %s', (_c, payload) => {
      const token = jwt.sign(payload, secret, {
        algorithm: 'HS256',
        expiresIn: 60,
      });

      expect(() => service.verifyResetToken(token, 'hash-actual')).toThrow(
        jwt.JsonWebTokenError,
      );
    });

    it('rechaza un token de recuperación vencido', () => {
      const expired = jwt.sign(
        { userId: 3, purpose: 'reset', pwd: 'x' },
        secret,
        { algorithm: 'HS256', expiresIn: -10 },
      );

      expect(() => service.decodeResetToken(expired)).toThrow(
        jwt.TokenExpiredError,
      );
    });
  });
});
