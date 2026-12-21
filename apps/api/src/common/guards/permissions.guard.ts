import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC, PERMISSIONS_KEY } from '../decorators';
import type { PermissionCode } from '../permissions';
import { hasPermission, type AuthRequest } from '../types';

/** Module/action-level check. Company, department and record-level checks happen in services. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector) {}

  canActivate(ctx: ExecutionContext): boolean {
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const required = this.reflector.getAllAndOverride<PermissionCode[]>(PERMISSIONS_KEY, [ctx.getHandler(), ctx.getClass()]);
    if (!required?.length) return true;
    const user = ctx.switchToHttp().getRequest<AuthRequest>().user;
    if (!user) return false;
    const missing = required.filter((p) => !hasPermission(user, p));
    if (missing.length) throw new ForbiddenException(`Missing permission: ${missing.join(', ')}`);
    return true;
  }
}
