import type { User } from './entities/user.entity.js';

// Cuentas con navegación especial en la UI. No son permisos: la API valida
// cada petición según el rol. Las listas solo viven en la API y al UI le
// llegan los indicadores ya calculados; antes los correos iban en el
// JavaScript público.

/** Solo consultan HDS (hojas de seguridad): la UI les muestra HDS y análisis. */
export const HDS_ONLY_EMAILS: readonly string[] = [
  'cosmeticostrujillo0023@gmail.com',
];

/**
 * Su dashboard no ofrece "Comportamiento inseguro" ni "Condición insegura"
 * entre los tipos de hallazgo.
 */
export const RESTRICTED_DASHBOARD_EMAILS: readonly string[] = [
  'glora@hadainternational.com',
];

const inList = (list: readonly string[], user: Pick<User, 'email'>) =>
  list.includes(
    user.email
      ?.normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim()
      .toLowerCase(),
  );

export const isHdsOnly = (user: Pick<User, 'email'>): boolean =>
  inList(HDS_ONLY_EMAILS, user);

export const hasRestrictedDashboard = (user: Pick<User, 'email'>): boolean =>
  inList(RESTRICTED_DASHBOARD_EMAILS, user);
