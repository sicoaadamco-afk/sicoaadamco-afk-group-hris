import type { Request } from 'express';
import type { PermissionCode } from './permissions';

export type Scope = 'GROUP' | 'COMPANY' | 'DEPARTMENT' | 'TEAM' | 'SELF';

export interface Grant {
  roleCode: string;
  scope: Scope;
  companyId: string | null;
  departmentId: string | null;
  permissions: Set<PermissionCode>;
}

export interface AuthUser {
  id: string;
  email: string;
  displayName: string;
  employeeId: string | null;
  mustChangePassword: boolean;
  sessionId: string;
  grants: Grant[];
}

export interface AuthRequest extends Request {
  user?: AuthUser;
}

export function hasPermission(user: AuthUser, p: PermissionCode): boolean {
  return user.grants.some((g) => g.permissions.has(p));
}

export function clientInfo(req: Request) {
  return { ipAddress: req.ip ?? null, userAgent: (req.headers['user-agent'] as string | undefined)?.slice(0, 300) ?? null };
}
