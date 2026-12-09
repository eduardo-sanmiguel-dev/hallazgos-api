import { EventEmitter } from 'node:events';

import type { NextFunction, Request, Response } from 'express';

import { httpAccessLog } from './http-access-log.middleware.js';

describe('httpAccessLog', () => {
  const ship = jest.fn();
  const middleware = httpAccessLog({ ship });

  const run = (
    request: Partial<Request>,
    statusCode = 200,
  ): { next: NextFunction; finish: () => void } => {
    const response = Object.assign(new EventEmitter(), { statusCode });
    const next = jest.fn();
    middleware(
      { method: 'GET', ip: '10.0.0.1', ...request } as Request,
      response as unknown as Response,
      next,
    );
    return { next, finish: () => response.emit('finish') };
  };

  beforeEach(() => ship.mockClear());

  it('registra la petición al terminar, sin query string', () => {
    const { next, finish } = run({
      originalUrl: '/api/v1/evidences?token=secreto',
    });

    expect(next).toHaveBeenCalledTimes(1);
    expect(ship).not.toHaveBeenCalled();
    finish();

    expect(ship).toHaveBeenCalledWith({
      level: 'log',
      context: 'HTTP',
      message: expect.stringMatching(/^GET \/api\/v1\/evidences 200 \d+ms$/),
      method: 'GET',
      path: '/api/v1/evidences',
      status: 200,
      duration_ms: expect.any(Number),
      ip: '10.0.0.1',
      sec_fetch_site: 'missing',
    });
  });

  it('registra la marca del navegador (Sec-Fetch-Site) para distinguir scripts', () => {
    const { finish } = run({
      originalUrl: '/api/v1/evidences',
      headers: { 'sec-fetch-site': 'same-site' },
    });
    finish();

    expect(ship.mock.calls[0][0]).toMatchObject({
      sec_fetch_site: 'same-site',
    });
  });

  it('sin sesión ni user-agent no agrega esos campos', () => {
    const { finish } = run({ originalUrl: '/api/v1/auth/login', headers: {} });
    finish();

    const [entry] = ship.mock.calls[0];
    expect(entry).not.toHaveProperty('user_id');
    expect(entry).not.toHaveProperty('user_agent');
  });

  it('identifica al usuario en sesión y el cliente, sin datos personales', () => {
    const { finish } = run({
      originalUrl: '/api/v1/evidences',
      headers: { 'user-agent': `python-requests/2.32 ${'x'.repeat(300)}` },
      user: { id: 38, email: 'persona@empresa.com' } as Request['user'],
    });
    finish();

    const [entry] = ship.mock.calls[0];
    expect(entry).toMatchObject({ user_id: 38 });
    expect(entry.user_agent).toMatch(/^python-requests\/2\.32 /);
    expect(entry.user_agent).toHaveLength(200);
    expect(JSON.stringify(entry)).not.toContain('persona@empresa.com');
  });

  it.each([
    [404, 'warn'],
    [500, 'error'],
  ])('status %i se registra como %s', (status, level) => {
    const { finish } = run({ originalUrl: '/api/v1/x' }, status);
    finish();

    expect(ship).toHaveBeenCalledWith(expect.objectContaining({ level }));
  });

  it('omite el health check', () => {
    const { next, finish } = run({ originalUrl: '/api/v1/health' });
    finish();

    expect(next).toHaveBeenCalledTimes(1);
    expect(ship).not.toHaveBeenCalled();
  });
});
