import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { createHmac, timingSafeEqual } from 'crypto';
import jwt from 'jsonwebtoken';

import { expireTime } from '../shared/utils/index.js';

// Algoritmo con el que se firmaban los tokens (default de jsonwebtoken):
// fijarlo evita aceptar tokens firmados con otro algoritmo.
const JWT_ALGORITHM = 'HS256';

// Vigencia del token del correo de recuperación de contraseña.
const RESET_TOKEN_EXPIRES_IN = '5m';

export const TOKEN_PURPOSE = {
  session: 'session',
  reset: 'reset',
} as const;
type TokenPurpose = (typeof TOKEN_PURPOSE)[keyof typeof TOKEN_PURPOSE];

export interface JwtPayload {
  userId: number;
  // verify exige `session` y decodeResetToken exige `reset`. Un token sin
  // propósito se rechaza en ambos.
  purpose?: TokenPurpose;
  // Solo en tokens de recuperación: huella de la contraseña vigente al
  // emitirlo (ver passwordFingerprint).
  pwd?: string;
  // Solo en tokens de sesión (verify la exige): versión de sesión del
  // usuario al emitirlo (ver isCurrentSession).
  tv?: number;
  iat: number;
  exp: number;
}

/**
 * El token de sesión sigue vigente para el usuario: su versión es la actual.
 * Al cerrar sesión en todos los dispositivos o cambiar la contraseña la
 * versión del usuario sube y los tokens anteriores dejan de servir. Un token
 * sin versión nunca es vigente.
 */
export function isCurrentSession(
  payload: Pick<JwtPayload, 'tv'>,
  user: { tokenVersion?: number },
): boolean {
  return payload.tv === (user.tokenVersion ?? 0);
}

@Injectable()
export class JwtService {
  secretKey: string;

  constructor(private readonly configService: ConfigService) {
    this.secretKey = this.configService.get<string>('jwt.secretKey');
  }

  /**
   * Token de sesión (cookie/Authorization) de 30 días, con la versión de
   * sesión vigente del usuario (`tokenVersion`).
   */
  create(userId: number, tokenVersion = 0): string {
    // `expiresIn` es una duración relativa (segundos). Antes recibía un
    // timestamp absoluto y los tokens quedaban vigentes por décadas.
    return jwt.sign(
      { userId, purpose: TOKEN_PURPOSE.session, tv: tokenVersion },
      this.secretKey,
      { algorithm: JWT_ALGORITHM, expiresIn: expireTime },
    );
  }

  /**
   * Token del correo de recuperación (5 minutos). Lleva la huella de la
   * contraseña actual: en cuanto la contraseña cambia deja de servir, así que
   * es de un solo uso sin guardar nada en la base.
   */
  createResetToken(userId: number, currentPasswordHash: string): string {
    return jwt.sign(
      {
        userId,
        purpose: TOKEN_PURPOSE.reset,
        pwd: this.passwordFingerprint(currentPasswordHash),
      },
      this.secretKey,
      { algorithm: JWT_ALGORITHM, expiresIn: RESET_TOKEN_EXPIRES_IN },
    );
  }

  /**
   * Verifica un token de SESIÓN. Rechaza:
   * - los de recuperación y los que no traen `purpose`: los emitidos antes del
   *   2026-10-19 no lo traen y vencían en décadas (expiresIn recibía un
   *   timestamp absoluto);
   * - los que no traen versión de sesión (`tv`), que no se podrían revocar;
   * - los que no vencen o duran más que una sesión, aunque estén bien
   *   firmados.
   */
  verify(token: string): JwtPayload {
    const payload = this.decodeAndVerify(token);

    if (payload.purpose !== TOKEN_PURPOSE.session) {
      throw new jwt.JsonWebTokenError('El token no es de sesión');
    }
    if (!Number.isInteger(payload.tv) || payload.tv < 0) {
      throw new jwt.JsonWebTokenError('El token no trae versión de sesión');
    }
    if (
      !Number.isInteger(payload.iat) ||
      !Number.isInteger(payload.exp) ||
      payload.exp - payload.iat > expireTime
    ) {
      throw new jwt.JsonWebTokenError('El token dura más que una sesión');
    }

    return payload;
  }

  /**
   * Verifica un token de RECUPERACIÓN y que siga correspondiendo a la
   * contraseña actual del usuario (no usado aún).
   */
  verifyResetToken(token: string, currentPasswordHash: string): JwtPayload {
    const payload = this.decodeResetToken(token);

    if (!this.sameFingerprint(payload.pwd, currentPasswordHash)) {
      throw new jwt.JsonWebTokenError('El token ya fue utilizado');
    }

    return payload;
  }

  /** Firma, vigencia y propósito de un token de recuperación. */
  decodeResetToken(token: string): JwtPayload {
    const payload = this.decodeAndVerify(token);

    if (payload.purpose !== TOKEN_PURPOSE.reset || !payload.pwd) {
      throw new jwt.JsonWebTokenError('El token no es de recuperación');
    }

    return payload;
  }

  private decodeAndVerify(token: string): JwtPayload {
    const payload = jwt.verify(token, this.secretKey, {
      algorithms: [JWT_ALGORITHM],
    });
    if (
      typeof payload === 'string' ||
      !Number.isInteger(payload.userId) ||
      payload.userId <= 0
    ) {
      throw new jwt.JsonWebTokenError('Usuario del token no válido');
    }
    return payload as JwtPayload;
  }

  /**
   * HMAC del hash de la contraseña: identifica la contraseña vigente sin
   * exponer el hash (el payload del JWT es legible por cualquiera).
   */
  private passwordFingerprint(passwordHash: string): string {
    return createHmac('sha256', this.secretKey)
      .update(passwordHash ?? '')
      .digest('base64url');
  }

  private sameFingerprint(fingerprint: string, passwordHash: string) {
    const expected = Buffer.from(this.passwordFingerprint(passwordHash));
    // decodeResetToken ya exige la huella (pwd).
    const received = Buffer.from(fingerprint);
    return (
      expected.length === received.length && timingSafeEqual(expected, received)
    );
  }
}
