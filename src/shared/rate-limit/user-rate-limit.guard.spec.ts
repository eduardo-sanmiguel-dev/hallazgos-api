import { Controller, Get, HttpStatus, Module, UseGuards } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';

import { RequestContextService } from '../services/request-context.service.js';
import { RateLimitService } from './rate-limit.service.js';
import {
  TOO_MANY_QUERIES,
  UserRateLimit,
  UserRateLimitGuard,
} from './user-rate-limit.guard.js';

const RULES = [{ limit: 2, windowSeconds: 60 }];

@Controller('demo')
class DemoController {
  @Get('limited')
  @UserRateLimit('demo', RULES)
  limited() {
    return { ok: true };
  }

  // El guard sin el decorador (sin reglas) no hace nada.
  @Get('plain')
  @UseGuards(UserRateLimitGuard)
  plain() {
    return { ok: true };
  }
}

describe('UserRateLimit', () => {
  let app: INestApplication;
  let consume: jest.Mock;
  let userId: number | undefined;

  const start = async (withLimiter = true) => {
    consume = jest.fn().mockResolvedValue(null);
    @Module({
      controllers: [DemoController],
      providers: [
        UserRateLimitGuard,
        {
          provide: RequestContextService,
          useValue: {
            get userOrNull() {
              return userId ? { id: userId } : null;
            },
          },
        },
        ...(withLimiter
          ? [{ provide: RateLimitService, useValue: { consume } }]
          : []),
      ],
    })
    class DemoModule {}
    const moduleRef = await Test.createTestingModule({
      imports: [DemoModule],
    }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
  };

  beforeEach(() => {
    userId = 9;
  });
  afterEach(() => app?.close());

  it('cuenta cada uso del usuario con el nombre y las reglas del endpoint', async () => {
    await start();

    await request(app.getHttpServer()).get('/demo/limited').expect(200);

    expect(consume).toHaveBeenCalledWith('demo', 9, RULES);
  });

  it('al rebasarlo responde 429 con su código, texto y Retry-After', async () => {
    await start();
    consume.mockResolvedValue({ rule: RULES[0], count: 3, retryAfter: 42 });

    const response = await request(app.getHttpServer()).get('/demo/limited');

    expect(response.status).toBe(HttpStatus.TOO_MANY_REQUESTS);
    expect(response.headers['retry-after']).toBe('42');
    expect(response.body).toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      message: TOO_MANY_QUERIES,
    });
  });

  it('el guard sin reglas no cuenta', async () => {
    await start();

    await request(app.getHttpServer()).get('/demo/plain').expect(200);

    expect(consume).not.toHaveBeenCalled();
  });

  it('sin usuario en sesión no cuenta', async () => {
    await start();
    userId = undefined;

    await request(app.getHttpServer()).get('/demo/limited').expect(200);

    expect(consume).not.toHaveBeenCalled();
  });

  it('sin RateLimitService (módulos de prueba) no limita', async () => {
    await start(false);

    await request(app.getHttpServer()).get('/demo/limited').expect(200);
  });
});
