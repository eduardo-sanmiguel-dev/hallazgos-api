import {
  buildAdmin,
  buildSupervisor,
  buildUser,
} from '../../test/utils/index.js';
import { EPP_USER_EMAILS, hasEppAccess } from './epp-access.js';

describe('hasEppAccess', () => {
  it('el administrador siempre tiene acceso', () => {
    expect(hasEppAccess(buildAdmin())).toBe(true);
  });

  it.each([
    ['tal cual', EPP_USER_EMAILS[0]],
    ['con mayúsculas y espacios', `  ${EPP_USER_EMAILS[0].toUpperCase()} `],
  ])('un correo de la lista tiene acceso (%s)', (_case, email) => {
    expect(hasEppAccess(buildUser({ email }))).toBe(true);
  });

  it.each([buildUser(), buildSupervisor(), buildUser({ email: undefined })])(
    'cualquier otro usuario no',
    (user) => {
      expect(hasEppAccess(user)).toBe(false);
    },
  );
});
