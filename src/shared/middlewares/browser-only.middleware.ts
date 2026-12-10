import {
  ForbiddenException,
  Injectable,
  type NestMiddleware,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { NextFunction, Request, Response } from 'express';

import { ENV_PRODUCTION } from '../constants/index.js';
import { apiError, ERROR_CODES } from '../errors/error-codes.js';

export const BROWSER_REQUIRED_MESSAGE =
  'ComportArte solo se puede usar desde un navegador web.';

/**
 * El API solo atiende a la app en el navegador: rechaza con 403 la petición
 * que no trae `Sec-Fetch-Site`. Todos los navegadores actuales la mandan en
 * cada petición (fetch, imágenes, descargas, navegación); un script o curl no,
 * salvo que la agregue a propósito. No es una barrera infalible: corta la
 * extracción por script casual.
 *
 * Origen (dic-2026): un script con una cuenta autorizada descargaba todos los
 * hallazgos de una planta, página por página. En el log HTTP
 * (`sec_fetch_site`), todos los usuarios con sesión la mandaban y solo ese
 * script no. Los límites por usuario (`@UserRateLimit`) quedan como red de
 * seguridad.
 *
 * Solo en producción: las pruebas e2e y de base de datos usan supertest, que
 * no la manda. `/health` queda fuera (monitoreo). Safari de iOS ≤16.3 no la
 * manda; no había usuarios con él al activarlo.
 */
@Injectable()
export class BrowserOnlyMiddleware implements NestMiddleware {
  private readonly enabled: boolean;

  constructor(config: ConfigService) {
    this.enabled = config.get<string>('environment') === ENV_PRODUCTION;
  }

  use(req: Request, _res: Response, next: NextFunction) {
    if (!this.enabled || req.headers['sec-fetch-site']) {
      next();
      return;
    }

    throw new ForbiddenException(
      apiError(BROWSER_REQUIRED_MESSAGE, ERROR_CODES.forbidden),
    );
  }
}
