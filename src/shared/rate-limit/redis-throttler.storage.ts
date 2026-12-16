import {
  ThrottlerStorageService,
  type ThrottlerStorage,
} from '@nestjs/throttler';
import type { ThrottlerStorageRecord } from '@nestjs/throttler/dist/throttler-storage-record.interface.js';

import type { CacheService } from '../cache/cache.service.js';

/**
 * Almacén de @nestjs/throttler respaldado por el Redis compartido entre las
 * instancias de PM2. Sin Redis (dev, pruebas o fallo temporal), cae al
 * almacenamiento en memoria por proceso para nunca dejar sin límite a auth.
 */
export class RedisThrottlerStorage implements ThrottlerStorage {
  private readonly fallback = new ThrottlerStorageService();

  constructor(private readonly cache: CacheService) {}

  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    throttlerName: string,
  ): Promise<ThrottlerStorageRecord> {
    const windowSeconds = Math.max(1, Math.ceil(ttl / 1000));
    const nowSeconds = Math.floor(Date.now() / 1000);
    const window = Math.floor(nowSeconds / windowSeconds);
    const timeToExpire = (window + 1) * windowSeconds - nowSeconds;
    const totalHits = await this.cache.increment(
      `throttle:${throttlerName}:${windowSeconds}:${key}:${window}`,
      timeToExpire + 60,
    );

    if (totalHits === null) {
      return this.fallback.increment(
        key,
        ttl,
        limit,
        blockDuration,
        throttlerName,
      );
    }

    const isBlocked = totalHits > limit;
    return {
      totalHits,
      timeToExpire,
      isBlocked,
      timeToBlockExpire: isBlocked ? timeToExpire : 0,
    };
  }
}
