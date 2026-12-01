import { ROLE_ADMINISTRADOR } from '../shared/constants/index.js';
import type { User } from '../users/entities/user.entity.js';

/**
 * Correos que, sin ser administradores, operan EPP e inspección de
 * extintores (registrar entregas e inspecciones). La lista solo vive en la
 * API: al UI le llega `eppAccess` del usuario en sesión ya calculado.
 */
export const EPP_USER_EMAILS: readonly string[] = [
  'malonso@hadainternational.com',
];

/** Administrador o correo de la lista de EPP. */
export const hasEppAccess = (user: Pick<User, 'email' | 'role'>): boolean =>
  user.role === ROLE_ADMINISTRADOR ||
  EPP_USER_EMAILS.includes(user.email?.trim().toLowerCase());
