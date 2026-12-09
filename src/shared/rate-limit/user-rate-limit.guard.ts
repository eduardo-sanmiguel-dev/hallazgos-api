import {
  applyDecorators,
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  Optional,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';

import { apiError, ERROR_CODES } from '../errors/error-codes.js';
import { RequestContextService } from '../services/request-context.service.js';
import { RateLimitService, type RateLimitRule } from './rate-limit.service.js';

const USER_RATE_LIMIT = Symbol('USER_RATE_LIMIT');

interface UserRateLimitOptions {
  name: string;
  rules: RateLimitRule[];
}

export const TOO_MANY_QUERIES =
  'Hiciste muchas consultas seguidas. Espera unos minutos e intenta de nuevo.';

/**
 * Límite de usos por usuario de un endpoint (ver RateLimitService). Al
 * rebasarlo responde 429 TOO_MANY_REQUESTS con Retry-After.
 */
export const UserRateLimit = (name: string, rules: RateLimitRule[]) =>
  applyDecorators(
    SetMetadata(USER_RATE_LIMIT, {
      name,
      rules,
    } satisfies UserRateLimitOptions),
    UseGuards(UserRateLimitGuard),
  );

@Injectable()
export class UserRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly requestContext: RequestContextService,
    // Sin él (módulos de prueba sin el caché) no limita.
    @Optional() private readonly rateLimit?: RateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const options = this.reflector.get<UserRateLimitOptions | undefined>(
      USER_RATE_LIMIT,
      context.getHandler(),
    );
    if (!options || !this.rateLimit) return true;
    // Sin sesión, JwtMiddleware ya respondió 401.
    const userId = this.requestContext.userOrNull?.id;
    if (!userId) return true;

    const exceeded = await this.rateLimit.consume(
      options.name,
      userId,
      options.rules,
    );
    if (!exceeded) return true;

    context
      .switchToHttp()
      .getResponse<Response>()
      .setHeader('Retry-After', String(exceeded.retryAfter));
    throw new HttpException(
      apiError(TOO_MANY_QUERIES, ERROR_CODES.tooManyRequests),
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }
}
