import { ConfigService } from '@nestjs/config';

import { memoryCacheClient } from '../../../test/utils/index.js';
import { CacheService } from '../cache/cache.service.js';
import { RedisThrottlerStorage } from './redis-throttler.storage.js';

describe('RedisThrottlerStorage', () => {
  const emptyConfig = { get: () => undefined } as unknown as ConfigService;

  it('cuenta intentos compartidos en Redis y marca bloqueado al rebasar el límite', async () => {
    const cache = new CacheService(emptyConfig, memoryCacheClient());
    const storage = new RedisThrottlerStorage(cache);

    const first = await storage.increment('ip:1', 60_000, 2, 0, 'auth');
    const second = await storage.increment('ip:1', 60_000, 2, 0, 'auth');
    const third = await storage.increment('ip:1', 60_000, 2, 0, 'auth');

    expect(first).toMatchObject({
      totalHits: 1,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    expect(second).toMatchObject({
      totalHits: 2,
      isBlocked: false,
      timeToBlockExpire: 0,
    });
    expect(third).toMatchObject({ totalHits: 3, isBlocked: true });
    expect(third.timeToBlockExpire).toBeGreaterThan(0);
  });

  it('sin Redis cae al almacén en memoria por proceso', async () => {
    const cache = new CacheService(emptyConfig);
    const storage = new RedisThrottlerStorage(cache);

    const first = await storage.increment('ip:2', 60_000, 2, 0, 'auth');
    const second = await storage.increment('ip:2', 60_000, 2, 0, 'auth');

    expect(first.totalHits).toBe(1);
    expect(second.totalHits).toBe(2);
  });
});
