import type { NextFunction, Request, Response } from 'express';

import type { OpenObserveLogger } from '../services/openobserve-logger.js';

// El monitoreo consulta el health check a cada rato: no aporta al log.
const SKIPPED_PATHS = new Set(['/api/v1/health']);

/** Un user-agent más largo no ayuda a identificar el cliente y engorda el log. */
const USER_AGENT_MAX = 200;

/**
 * Registra cada petición HTTP en OpenObserve (método, ruta, status,
 * duración). La ruta va sin query string: puede llevar tokens.
 *
 * `user_id` (lo pone JwtMiddleware) y `user_agent` permiten saber quién hace
 * una petición. Sin ellos, en dic-2026 un script que descargaba todos los
 * hallazgos cada 30 min solo se distinguía por su IP. Nunca el correo ni el
 * token: solo el id.
 *
 * `sec_fetch_site`: los navegadores mandan solos la cabecera Sec-Fetch-Site
 * (la app no puede quitarla); un script no, salvo a propósito. Por ahora solo
 * se registra ("missing" si no llega) para ver si algún usuario real llega
 * sin ella (p. ej. iPhone con iOS 16.3 o anterior) antes de exigirla.
 */
export const httpAccessLog =
  (logger: Pick<OpenObserveLogger, 'ship'>) =>
  (req: Request, res: Response, next: NextFunction) => {
    const path = req.originalUrl.split('?')[0];
    if (SKIPPED_PATHS.has(path)) return next();

    const start = process.hrtime.bigint();

    res.on('finish', () => {
      const status = res.statusCode;
      const durationMs = Math.round(
        Number(process.hrtime.bigint() - start) / 1e6,
      );

      logger.ship({
        level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'log',
        context: 'HTTP',
        message: `${req.method} ${path} ${status} ${durationMs}ms`,
        method: req.method,
        path,
        status,
        duration_ms: durationMs,
        ip: req.ip,
        sec_fetch_site: String(
          req.headers?.['sec-fetch-site'] ?? 'missing',
        ).slice(0, 20),
        ...(req.user?.id ? { user_id: req.user.id } : {}),
        ...(req.headers?.['user-agent']
          ? { user_agent: req.headers['user-agent'].slice(0, USER_AGENT_MAX) }
          : {}),
      });
    });

    next();
  };
