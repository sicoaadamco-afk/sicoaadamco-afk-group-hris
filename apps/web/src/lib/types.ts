export interface Me {
  id: string;
  email: string;
  displayName: string;
  employeeId: string | null;
  mustChangePassword: boolean;
  permissions: string[];
  roles: { role: string; scope: string; companyId: string | null; departmentId: string | null }[];
}

export interface Page<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
}

export interface Company { id: string; code: string; name: string; legalName: string | null; type: 'PARENT' | 'SUBSIDIARY'; parentId: string | null; industry: string | null; tin: string | null; address: string | null; isActive: boolean }
export interface Department { id: string; companyId: string; divisionId: string | null; parentId: string | null; code: string; name: string; headEmployeeId: string | null; isActive: boolean }
export interface Division { id: string; companyId: string; code: string; name: string; isActive: boolean }
export interface Location { id: string; companyId: string; code: string; name: string; type: string; address: string | null; isActive: boolean }
export interface Lookup { id: string; category: string; code: string; label: string; sortOrder: number; isActive: boolean; meta: Record<string, unknown> | null }
export interface DocumentType { id: string; code: string; name: string; category: string; requiredFor201: boolean; hasExpiry: boolean; isSensitive: boolean; isActive: boolean; sortOrder: number }
export interface SalaryGrade { id: string; code: string; name: string; level: number; minMonthly: string | null; maxMonthly: string | null; isActive: boolean }

export interface EmployeeRow {
  id: string;
  employeeNo: string;
  fullName: string;
  companyCode: string;
  companyName: string;
  departmentName: string;
  positionTitle: string | null;
  locationName: string | null;
  classification: string;
  status: string;
  dateHired: string;
  supervisorId: string | null;
  archivedAt: string | null;
}

export interface Personal {
  firstName: string;
  middleName?: string | null;
  lastName: string;
  suffix?: string | null;
  birthDate?: string | null;
  gender?: string | null;
  civilStatus?: string | null;
  email?: string | null;
  mobile?: string | null;
  address?: string | null;
  emergencyName?: string | null;
  emergencyRelation?: string | null;
  emergencyPhone?: string | null;
  restricted?: true;
}

export interface EmployeeDetail {
  id: string;
  employeeNo: string;
  version: number;
  fullName: string;
  archivedAt: string | null;
  employment: {
    companyId: string; companyName: string; companyCode: string;
    departmentId: string; departmentName: string;
    positionId: string | null; positionTitle: string | null;
    locationId: string | null; locationName: string | null;
    supervisorId: string | null; supervisorName: string | null;
    salaryGradeId: string | null; salaryGradeCode: string | null;
    classification: string; status: string;
    dateHired: string; regularizationDate: string | null; contractEndDate: string | null; separationDate: string | null;
  };
  personal: Personal;
  govIds: Record<'sss' | 'philhealth' | 'pagibig' | 'tin', { masked: string | null; isSet: boolean }>;
  monitoring: { probationEndDate: string | null; probationDaysLeft: number | null; contractDaysLeft: number | null };
  documents201: { required: number; complete: number; missing: string[]; expired: string[]; expiringSoon: number; percent: number } | null;
  pendingChangeRequests: number;
  can: { viewPersonal: boolean; revealGovIds: boolean; updatePersonal: boolean; requestChange: boolean; approve: boolean; viewDocuments: boolean; uploadDocuments: boolean; archive: boolean };
}

export interface ChangeRequest {
  id: string;
  referenceNo: string;
  employeeId: string;
  employeeNo: string;
  employeeName: string;
  companyCode: string;
  changeType: 'EMPLOYMENT' | 'GOV_IDS';
  movementType: string | null;
  effectiveDate: string | null;
  before: Record<string, unknown>;
  after: Record<string, unknown>;
  reason: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'CANCELLED';
  requestedBy: string;
  createdAt: string;
  decidedAt: string | null;
  decisionRemarks: string | null;
  canDecide: boolean;
  canCancel: boolean;
}
