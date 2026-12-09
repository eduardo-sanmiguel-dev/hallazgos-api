import { Global, Module } from '@nestjs/common';

import { CacheInvalidationSubscriber } from './cache-invalidation.subscriber.js';
import { CacheService } from './cache.service.js';
import { RateLimitService } from '../rate-limit/rate-limit.service.js';

/**
 * Caché Redis de catálogos y dashboard (ver CacheService) y contadores de
 * límites por usuario (RateLimitService), en el mismo Redis.
 */
@Global()
@Module({
  providers: [CacheService, CacheInvalidationSubscriber, RateLimitService],
  exports: [CacheService, RateLimitService],
})
export class CacheModule {}
