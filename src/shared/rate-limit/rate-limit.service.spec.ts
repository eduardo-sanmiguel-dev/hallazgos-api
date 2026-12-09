import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { ENV_DEVELOPMENT, ENV_PRODUCTION } from '../constants/index.js';
import type { CacheService } from '../cache/cache.service.js';
import { MEXICO_DAY, RateLimitService } from './rate-limit.service.js';

const config = (environment: string) =>
  ({ get: () => environment }) as unknown as ConfigService;

// 2026-12-09 13:30:15 UTC (07:30:15 en México).
const NOW = Date.UTC(2026, 11, 9, 13, 30, 15);

describe('RateLimitService', () => {
  let counters: Map<string, number>;
  let ttls: Map<string, number>;
  let cache: { increment: jest.Mock };
  let warn: jest.SpyInstance;

  const service = (environment = ENV_PRODUCTION) =>
    new RateLimitService(cache as unknown as CacheService, config(environment));

  beforeEach(() => {
    counters = new Map();
    ttls = new Map();
    cache = {
      increment: jest.fn(async (key: string, ttl: number) => {
        const next = (counters.get(key) ?? 0) + 1;
        counters.set(key, next);
        ttls.set(key, ttl);
        return next;
      }),
    };
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
  });
  afterEach(() => warn.mockRestore());

  const rules = [
    { limit: 2, windowSeconds: 60 },
    { limit: 3, windowSeconds: 3600 },
  ];

  it('deja pasar hasta el límite y luego dice cuál regla se rebasó', async () => {
    const limiter = service();

    expect(await limiter.consume('lista', 5, rules, NOW)).toBeNull();
    expect(await limiter.consume('lista', 5, rules, NOW)).toBeNull();
    const exceeded = await limiter.consume('lista', 5, rules, NOW);

    expect(exceeded).toEqual({
      rule: rules[0],
      count: 3,
      // Faltan 45 s para terminar el minuto.
      retryAfter: 45,
    });
  });

  it('cuenta por usuario y por nombre', async () => {
    const limiter = service();
    for (let i = 0; i < 2; i++) await limiter.consume('lista', 5, rules, NOW);

    expect(await limiter.consume('lista', 6, rules, NOW)).toBeNull();
    expect(await limiter.consume('otra', 5, rules, NOW)).toBeNull();
  });

  it('una ventana nueva vuelve a empezar; la de una hora sigue contando', async () => {
    const limiter = service();
    for (let i = 0; i < 2; i++) await limiter.consume('lista', 5, rules, NOW);

    const nextMinute = NOW + 60_000;
    const exceeded = await limiter.consume('lista', 5, rules, nextMinute);
    expect(exceeded).toBeNull();
    expect((await limiter.consume('lista', 5, rules, nextMinute))?.rule).toBe(
      rules[1],
    );
  });

  it('el día empieza a medianoche de México y el contador vence al terminar', async () => {
    const day = [{ limit: 1, ...MEXICO_DAY }];
    const limiter = service();

    await limiter.consume('login', 5, day, NOW);
    const exceeded = await limiter.consume('login', 5, day, NOW);

    // De 07:30:15 a medianoche de México: 16 h 29 min 45 s.
    expect(exceeded.retryAfter).toBe(16 * 3600 + 29 * 60 + 45);
    const [key] = [...ttls.keys()];
    expect(ttls.get(key)).toBe(exceeded.retryAfter + 60);
    // A las 23:59:59 de México sigue el mismo día; a las 00:00, otro.
    const lastSecond = NOW + (exceeded.retryAfter - 1) * 1000;
    expect(await limiter.consume('login', 5, day, lastSecond)).not.toBeNull();
    expect(
      await limiter.consume('login', 5, day, lastSecond + 1000),
    ).toBeNull();
  });

  it('avisa una sola vez por ventana, en el primer rechazo', async () => {
    const limiter = service();
    for (let i = 0; i < 5; i++) await limiter.consume('lista', 5, rules, NOW);

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('usuario 5');
  });

  it('sin Redis (increment null) no limita', async () => {
    cache.increment.mockResolvedValue(null);
    const limiter = service();

    for (let i = 0; i < 5; i++)
      expect(await limiter.consume('lista', 5, rules, NOW)).toBeNull();
  });

  it('fuera de producción no cuenta nada (las e2e inician sesión decenas de veces)', async () => {
    const limiter = service(ENV_DEVELOPMENT);

    for (let i = 0; i < 5; i++)
      expect(await limiter.consume('lista', 5, rules)).toBeNull();
    expect(cache.increment).not.toHaveBeenCalled();
  });
});
