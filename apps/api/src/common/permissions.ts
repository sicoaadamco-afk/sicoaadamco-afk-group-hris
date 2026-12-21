/** Permission catalog. Roles are configurable; these codes are what the code checks. */
export const PERMISSIONS = {
  'dashboard.view': ['dashboard', 'View the HR dashboard'],
  'org.read': ['organization', 'View companies, departments, branches and lookups'],
  'org.manage': ['organization', 'Create and edit companies, divisions, departments and locations'],
  'position.read': ['positions', 'View positions and manpower complement'],
  'position.manage': ['positions', 'Create and edit positions and approved headcount'],
  'employee.read': ['employees', 'View employee master records within scope'],
  'employee.create': ['employees', 'Create new employee records'],
  'employee.update': ['employees', 'Edit personal and contact details'],
  'employee.archive': ['employees', 'Archive employee records'],
  'employee.personal.read': ['employees', 'View birthdate, address, contact and emergency details'],
  'employee.govid.read': ['employees', 'View full SSS, PhilHealth, Pag-IBIG and TIN numbers'],
  'document.read': ['documents', 'View and download 201 file documents'],
  'document.upload': ['documents', 'Upload and replace 201 file documents'],
  'document.sensitive.read': ['documents', 'View disciplinary, medical and other sensitive documents'],
  'changerequest.create': ['approvals', 'Request changes to controlled master-file fields'],
  'changerequest.approve': ['approvals', 'Approve or reject master-file change requests'],
  'user.read': ['security', 'View user accounts'],
  'user.manage': ['security', 'Create, deactivate and assign roles to user accounts'],
  'role.manage': ['security', 'Create and edit roles and their permissions'],
  'audit.read': ['security', 'View the audit trail'],
  'settings.manage': ['settings', 'Manage lookups, document types and salary grades'],
  'report.export': ['reports', 'Export reports to Excel'],
  'self.view': ['self-service', 'View own profile and documents'],
} as const satisfies Record<string, readonly [string, string]>;

export type PermissionCode = keyof typeof PERMISSIONS;
export const ALL_PERMISSIONS = Object.keys(PERMISSIONS) as PermissionCode[];
