import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';
import type { PermissionCode } from '../permissions';
import type { AuthRequest, AuthUser } from '../types';

export const IS_PUBLIC = 'isPublic';
export const PERMISSIONS_KEY = 'permissions';
export const ALLOW_PENDING_PASSWORD = 'allowPendingPassword';

/** Route needs no login. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** User must hold every listed permission (in some scope). Data scoping is applied in the service. */
export const RequirePermissions = (...p: PermissionCode[]) => SetMetadata(PERMISSIONS_KEY, p);
/** Reachable while the user still has to change a temporary password. */
export const AllowPendingPassword = () => SetMetadata(ALLOW_PENDING_PASSWORD, true);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest<AuthRequest>().user!;
});
