import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { ENV_PRODUCTION } from '../constants/index.js';
import { CacheService } from '../cache/cache.service.js';

/** Máximo de `limit` usos en cada ventana de `windowSeconds`. */
export interface RateLimitRule {
  limit: number;
  windowSeconds: number;
  /**
   * Desfase (segundos) del inicio de la ventana respecto a UTC. Para que una
   * ventana de un día empiece a medianoche de México: -6 h.
   */
  offsetSeconds?: number;
}

/** Ventana diaria que empieza a medianoche de México (UTC-6, sin horario de verano). */
export const MEXICO_DAY: Omit<RateLimitRule, 'limit'> = {
  windowSeconds: 24 * 60 * 60,
  offsetSeconds: -6 * 60 * 60,
};

export interface RateLimitExceeded {
  rule: RateLimitRule;
  count: number;
  /** Segundos hasta que termina la ventana (cabecera Retry-After). */
  retryAfter: number;
}

/**
 * Límites por usuario (no por IP: en las oficinas muchos comparten una).
 * Ventanas fijas con un contador en el Redis del caché, compartido por los
 * procesos de PM2.
 *
 * Solo en producción: las pruebas e2e del UI inician sesión y consultan
 * listas decenas de veces por minuto con el mismo usuario. Sin Redis o si
 * falla, no limita (mejor dejar pasar que bloquear a todos).
 *
 * Origen (dic-2026): un script con una cuenta autorizada descargaba todos los
 * hallazgos de una planta, página por página, unas 15 veces al día.
 */
@Injectable()
export class RateLimitService {
  private readonly logger = new Logger(RateLimitService.name);
  private readonly enabled: boolean;

  constructor(
    private readonly cache: CacheService,
    config: ConfigService,
  ) {
    this.enabled = config.get<string>('environment') === ENV_PRODUCTION;
  }

  /**
   * Cuenta un uso de `name` por `userId` en cada regla. Devuelve la primera
   * regla rebasada, o null si puede seguir. Los usos rechazados también
   * cuentan: quien insiste sigue fuera hasta que termina la ventana.
   */
  async consume(
    name: string,
    userId: number,
    rules: RateLimitRule[],
    now = Date.now(),
  ): Promise<RateLimitExceeded | null> {
    if (!this.enabled) return null;

    const nowSeconds = Math.floor(now / 1000);
    const results = await Promise.all(
      rules.map(async (rule) => {
        const offset = rule.offsetSeconds ?? 0;
        const window = Math.floor((nowSeconds + offset) / rule.windowSeconds);
        const end = (window + 1) * rule.windowSeconds - offset;
        const retryAfter = end - nowSeconds;
        const count = await this.cache.increment(
          `ratelimit:${name}:${rule.windowSeconds}:${userId}:${window}`,
          retryAfter + 60,
        );
        return { rule, count, retryAfter };
      }),
    );

    const exceeded = results.find(
      ({ rule, count }) => count !== null && count > rule.limit,
    );
    if (!exceeded) return null;

    // Un aviso por ventana (el primer rechazo), no uno por petición.
    if (exceeded.count === exceeded.rule.limit + 1)
      this.logger.warn(
        `Límite ${name} rebasado por el usuario ${userId}: más de ${exceeded.rule.limit} en ${exceeded.rule.windowSeconds} s`,
      );

    return exceeded as RateLimitExceeded;
  }
}
