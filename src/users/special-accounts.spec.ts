import {
  buildAdmin,
  buildSupervisor,
  buildUser,
} from '../../test/utils/index.js';
import {
  HDS_ONLY_EMAILS,
  RESTRICTED_DASHBOARD_EMAILS,
  hasRestrictedDashboard,
  isHdsOnly,
} from './special-accounts.js';

describe.each([
  ['isHdsOnly', isHdsOnly, HDS_ONLY_EMAILS],
  [
    'hasRestrictedDashboard',
    hasRestrictedDashboard,
    RESTRICTED_DASHBOARD_EMAILS,
  ],
] as const)('%s', (_name, check, emails) => {
  it.each([
    ['tal cual', emails[0]],
    ['con mayúsculas y espacios', `  ${emails[0].toUpperCase()} `],
  ])('un correo de la lista sí (%s)', (_case, email) => {
    expect(check(buildUser({ email }))).toBe(true);
  });

  it.each([
    buildUser(),
    buildSupervisor(),
    buildAdmin(),
    buildUser({ email: undefined }),
  ])('cualquier otro usuario no', (user) => {
    expect(check(user)).toBe(false);
  });
});
