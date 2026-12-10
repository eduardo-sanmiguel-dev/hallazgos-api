import { ForbiddenException } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
import type { Request, Response } from 'express';

import {
  BROWSER_REQUIRED_MESSAGE,
  BrowserOnlyMiddleware,
} from './browser-only.middleware.js';

const configWith = (environment: string) =>
  ({ get: () => environment }) as unknown as ConfigService;

const requestWith = (headers: Record<string, string>) =>
  ({ headers }) as unknown as Request;

describe('BrowserOnlyMiddleware', () => {
  const response = {} as Response;

  describe('en producción', () => {
    const middleware = new BrowserOnlyMiddleware(configWith('production'));

    it.each(['same-site', 'same-origin', 'none', 'cross-site'])(
      'deja pasar la petición con Sec-Fetch-Site: %s',
      (site) => {
        const next = jest.fn();
        middleware.use(requestWith({ 'sec-fetch-site': site }), response, next);
        expect(next).toHaveBeenCalledTimes(1);
      },
    );

    it('rechaza con 403 la petición sin Sec-Fetch-Site (script)', () => {
      const next = jest.fn();
      let error: unknown;
      try {
        middleware.use(
          requestWith({ 'user-agent': 'Mozilla/5.0' }),
          response,
          next,
        );
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(ForbiddenException);
      expect((error as ForbiddenException).getResponse()).toEqual({
        message: BROWSER_REQUIRED_MESSAGE,
        code: 'FORBIDDEN',
      });
      expect(next).not.toHaveBeenCalled();
    });
  });

  it('fuera de producción deja pasar sin Sec-Fetch-Site', () => {
    const middleware = new BrowserOnlyMiddleware(configWith('development'));
    const next = jest.fn();
    middleware.use(requestWith({}), response, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});
