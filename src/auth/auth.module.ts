import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { ThrottlerModule } from '@nestjs/throttler';

import { CacheService } from '../shared/cache/cache.service.js';
import { RedisThrottlerStorage } from '../shared/rate-limit/redis-throttler.storage.js';
import { User } from '../users/entities/user.entity.js';
import { AuthService } from './auth.service.js';
import { AuthController } from './auth.controller.js';
import { JwtService } from './jwt.service.js';

@Module({
  imports: [
    TypeOrmModule.forFeature([User]),
    // Límites por IP compartidos entre instancias PM2 vía Redis (con fallback a
    // memoria sin Redis); cada endpoint fija el suyo con @Throttle.
    ThrottlerModule.forRootAsync({
      inject: [CacheService],
      useFactory: (cache: CacheService) => ({
        throttlers: [{ name: 'auth', ttl: 60_000, limit: 10 }],
        storage: new RedisThrottlerStorage(cache),
      }),
    }),
  ],
  controllers: [AuthController],
  providers: [AuthService, JwtService],
  exports: [AuthService, JwtService],
})
export class AuthModule {}
