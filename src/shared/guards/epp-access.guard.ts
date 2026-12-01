import {
  type CanActivate,
  type ExecutionContext,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';

import { hasEppAccess } from '../../epps/epp-access.js';
import { sessionEndedException } from '../errors/error-codes.js';

/**
 * Escrituras de EPP e inspección de extintores: administradores y los
 * correos de EPP_USER_EMAILS (los mismos que ven esas pantallas).
 */
@Injectable()
export class EppAccessGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const user = context.switchToHttp().getRequest().user;
    if (!user) throw sessionEndedException();
    if (!hasEppAccess(user))
      throw new ForbiddenException(
        'No tienes permiso para registrar o modificar EPP ni inspecciones de extintores',
      );
    return true;
  }
}
