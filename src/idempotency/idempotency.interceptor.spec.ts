import {
  BadRequestException,
  type CallHandler,
  ConflictException,
  type ExecutionContext,
  HttpException,
  Logger,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PassThrough } from 'stream';
import { lastValueFrom, of, throwError } from 'rxjs';
import { QueryFailedError } from 'typeorm';

import {
  Idempotent,
  IdempotencyInterceptor,
} from './idempotency.interceptor.js';
import type { ClaimResult, IdempotencyService } from './idempotency.service.js';

const KEY = '0b6f7c1e-3d0e-4a53-9a39-4f2a7f1d2c11';

class Controller {
  @Idempotent()
  marked() {}

  unmarked() {}
}

const buildRequest = (headers: Record<string, string> = {}) =>
  Object.assign(new PassThrough(), {
    method: 'POST',
    originalUrl: '/api/v1/evidences?x=1',
    headers,
    user: { id: 7 },
  });

const response = { setHeader: jest.fn() };

const contextFor = (
  req: ReturnType<typeof buildRequest>,
  handler: () => void = Controller.prototype.marked,
) =>
  ({
    getType: () => 'http',
    getHandler: () => handler,
    switchToHttp: () => ({
      getRequest: () => req,
      getResponse: () => response,
    }),
  }) as unknown as ExecutionContext;

describe('IdempotencyInterceptor', () => {
  let service: jest.Mocked<
    Pick<IdempotencyService, 'claim' | 'complete' | 'release' | 'markFailed'>
  >;
  let interceptor: IdempotencyInterceptor;
  let next: jest.Mocked<CallHandler>;

  beforeEach(() => {
    service = {
      claim: jest.fn(),
      complete: jest.fn().mockResolvedValue(undefined),
      release: jest.fn().mockResolvedValue(undefined),
      markFailed: jest.fn().mockResolvedValue(undefined),
    };
    interceptor = new IdempotencyInterceptor(
      new Reflector(),
      service as unknown as IdempotencyService,
    );
    next = { handle: jest.fn(() => of('ok')) };
    jest.spyOn(Logger.prototype, 'error').mockImplementation();
  });

  afterEach(() => jest.restoreAllMocks());

  const run = async (req = buildRequest({ 'idempotency-key': KEY })) => {
    const observable = await interceptor.intercept(contextFor(req), next);
    return lastValueFrom(observable);
  };

  const failure = (promise: Promise<unknown>) =>
    promise.then(
      () => undefined,
      (error: HttpException) => error,
    );

  it('sin header funciona como siempre (pestañas con la UI anterior)', async () => {
    await expect(run(buildRequest())).resolves.toBe('ok');
    expect(service.claim).not.toHaveBeenCalled();
  });

  it('en un endpoint sin @Idempotent() no consulta claves', async () => {
    const req = buildRequest({ 'idempotency-key': KEY });
    const observable = await interceptor.intercept(
      contextFor(req, Controller.prototype.unmarked),
      next,
    );

    await expect(lastValueFrom(observable)).resolves.toBe('ok');
    expect(service.claim).not.toHaveBeenCalled();
  });

  it('una clave que no es UUID responde 400', async () => {
    const req = buildRequest({ 'idempotency-key': 'abc' });
    req.end();

    const error = await failure(run(req));

    expect(error).toBeInstanceOf(BadRequestException);
    expect(service.claim).not.toHaveBeenCalled();
  });

  it('clave nueva: ejecuta el endpoint y guarda la respuesta con su estatus (ruta sin query)', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    response.setHeader.mockClear();

    await expect(run()).resolves.toBe('ok');
    expect(service.claim).toHaveBeenCalledWith(
      7,
      KEY,
      'POST /api/v1/evidences',
      null,
    );
    expect(service.complete).toHaveBeenCalledWith(7, KEY, 201, 'ok');
    expect(response.setHeader).not.toHaveBeenCalled();
  });

  it('calcula hash determinista para JSON (sin depender del orden de llaves) y omite hash en multipart', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    const reqA = Object.assign(
      buildRequest({
        'idempotency-key': KEY,
        'content-type': 'application/json',
      }),
      { body: { b: [1, undefined], a: { y: 2, x: 1, z: undefined } } },
    );
    const reqB = Object.assign(
      buildRequest({
        'idempotency-key': KEY,
        'content-type': 'application/json',
      }),
      { body: { a: { x: 1, y: 2 }, b: [1, null] } },
    );
    const reqMultipart = Object.assign(
      buildRequest({
        'idempotency-key': KEY,
        'content-type': 'multipart/form-data; boundary=abc',
      }),
      { body: { a: 1 } },
    );

    await run(reqA);
    await run(reqB);
    await run(reqMultipart);

    const hashA = service.claim.mock.calls[0][3];
    const hashB = service.claim.mock.calls[1][3];
    const hashMultipart = service.claim.mock.calls[2][3];
    expect(hashA).toMatch(/^[a-f0-9]{64}$/);
    expect(hashA).toBe(hashB);
    expect(hashMultipart).toBeNull();
  });

  it('clave terminada: devuelve la respuesta guardada sin ejecutar el endpoint y después de leer el cuerpo', async () => {
    service.claim.mockResolvedValue({ kind: 'done', response: { id: 9 } });
    const req = buildRequest({ 'idempotency-key': KEY });
    req.end(Buffer.alloc(64 * 1024));

    await expect(run(req)).resolves.toEqual({ id: 9 });
    expect(next.handle).not.toHaveBeenCalled();
    expect(req.readableEnded).toBe(true);
    // Avisa a la UI que ya se había guardado.
    expect(response.setHeader).toHaveBeenCalledWith(
      'Idempotent-Replayed',
      'true',
    );
  });

  it.each([
    ['processing', 409, 'IDEMPOTENCY_IN_PROGRESS'],
    ['unconfirmed', 409, 'IDEMPOTENCY_UNCONFIRMED'],
    ['mismatch', 422, 'IDEMPOTENCY_KEY_MISMATCH'],
  ] as const)(
    'clave %s: %i con código %s y sin ejecutar',
    async (kind, status, code) => {
      service.claim.mockResolvedValue({ kind } as ClaimResult);
      const req = buildRequest({ 'idempotency-key': KEY });
      req.end();

      const error = await failure(run(req));

      expect(error?.getStatus()).toBe(status);
      expect(error?.getResponse()).toMatchObject({ code });
      expect(next.handle).not.toHaveBeenCalled();
    },
  );

  it('error de datos o de reglas (4xx): libera la clave para reintentar', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    const conflict = new ConflictException('ya está cerrado');
    next.handle.mockReturnValue(throwError(() => conflict));

    await expect(failure(run())).resolves.toBe(conflict);
    expect(service.release).toHaveBeenCalledWith(7, KEY);
    expect(service.markFailed).not.toHaveBeenCalled();
  });

  it('error del servidor (5xx): conserva la clave como fallida, por si alcanzó a guardar', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    const crash = new Error('conexión perdida');
    next.handle.mockReturnValue(throwError(() => crash));

    await expect(failure(run())).resolves.toBe(crash);
    expect(service.markFailed).toHaveBeenCalledWith(7, KEY);
    expect(service.release).not.toHaveBeenCalled();
  });

  it('si el cuerpo ya se leyó completo no espera más para responder', async () => {
    const req = buildRequest({ 'idempotency-key': 'abc' });
    req.end();
    req.resume();
    await new Promise((resolve) => req.once('end', resolve));
    expect(req.readableEnded).toBe(true);

    const error = await failure(run(req));

    expect(error).toBeInstanceOf(BadRequestException);
  });

  it('si la subida se corta con error igual responde', async () => {
    const req = buildRequest({ 'idempotency-key': 'abc' });
    const pending = failure(run(req));
    req.emit('error', new Error('conexión cortada'));

    await expect(pending).resolves.toBeInstanceOf(BadRequestException);
  });

  it('un PATCH guarda la respuesta con estatus 200', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    const req = Object.assign(buildRequest({ 'idempotency-key': KEY }), {
      method: 'PATCH',
    });

    await expect(run(req)).resolves.toBe('ok');
    expect(service.complete).toHaveBeenCalledWith(7, KEY, 200, 'ok');
  });

  it('un duplicado de la base (23505) cuenta como 4xx: libera la clave', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    const duplicate = new QueryFailedError('INSERT', [], {
      code: '23505',
    } as never);
    next.handle.mockReturnValue(throwError(() => duplicate));

    await expect(failure(run())).resolves.toBe(duplicate);
    expect(service.release).toHaveBeenCalledWith(7, KEY);
  });

  it.each([
    ['release', new ConflictException('x'), new Error('BD caída'), 'BD caída'],
    ['markFailed', new Error('x'), 'sin conexión', 'sin conexión'],
  ] as const)(
    'si %s falla, lo registra y propaga el error original',
    async (method, original, cleanupError, message) => {
      service.claim.mockResolvedValue({ kind: 'new' });
      service[method].mockRejectedValue(cleanupError);
      next.handle.mockReturnValue(throwError(() => original));

      await expect(failure(run())).resolves.toBe(original);
      expect(Logger.prototype.error).toHaveBeenCalledWith(
        `No se pudo actualizar la clave ${KEY} (POST /api/v1/evidences) tras un error: ${message}`,
      );
    },
  );

  it('registra fallos de complete aunque no sean Error', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    service.complete.mockRejectedValue('sin conexión');

    await expect(run()).resolves.toBe('ok');
    expect(Logger.prototype.error).toHaveBeenCalledWith(
      expect.stringContaining('como terminada: sin conexión'),
    );
  });

  it('si no se puede marcar la clave como terminada, responde igual (ya se guardó)', async () => {
    service.claim.mockResolvedValue({ kind: 'new' });
    service.complete.mockRejectedValue(new Error('BD caída'));

    await expect(run()).resolves.toBe('ok');
  });
});
