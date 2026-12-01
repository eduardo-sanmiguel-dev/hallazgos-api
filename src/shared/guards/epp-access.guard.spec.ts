import {
  type ExecutionContext,
  ForbiddenException,
  UnauthorizedException,
} from '@nestjs/common';

import {
  buildAdmin,
  buildSupervisor,
  buildUser,
} from '../../../test/utils/index.js';
import { EPP_USER_EMAILS } from '../../epps/epp-access.js';
import { EppAccessGuard } from './epp-access.guard.js';

describe('EppAccessGuard', () => {
  const guard = new EppAccessGuard();
  const context = (user?: unknown) =>
    ({
      switchToHttp: () => ({ getRequest: () => ({ user }) }),
    }) as ExecutionContext;

  it.each([buildAdmin(), buildUser({ email: EPP_USER_EMAILS[0] })])(
    'permite al administrador y a los correos de EPP',
    (user) => expect(guard.canActivate(context(user))).toBe(true),
  );

  it.each([buildUser(), buildSupervisor()])(
    'rechaza a cualquier otro usuario antes de llegar al servicio',
    (user) => {
      expect(() => guard.canActivate(context(user))).toThrow(
        ForbiddenException,
      );
    },
  );

  it('rechaza una petición sin sesión', () =>
    expect(() => guard.canActivate(context())).toThrow(UnauthorizedException));
});
