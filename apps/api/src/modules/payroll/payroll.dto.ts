import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

const D = () => IsDateString({ strict: true });

export class StatutoryTableDto {
  @IsString() code: string;
  @D() effectiveFrom: string;
  @IsObject() data: Record<string, unknown>;
  @IsOptional() @IsString() @MaxLength(200) reference?: string;
}

export class ComponentDto {
  @IsString() @Matches(/^[A-Z0-9_]{2,20}$/) code: string;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsIn(['EARNING', 'DEDUCTION']) kind: string;
  @IsBoolean() taxable: boolean;
  @IsOptional() @IsBoolean() partOfBasic?: boolean;
  @IsOptional() @IsBoolean() deMinimis?: boolean;
  @IsOptional() @IsBoolean() otherBenefit?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}

export class RecurringDto {
  @IsUUID() employeeId: string;
  @IsUUID() componentId: string;
  @IsNumber() @Min(0.01) @Max(10_000_000) amount: number;
  @D() startDate: string;
  @IsOptional() @D() endDate?: string | null;
  @IsOptional() @IsString() @MaxLength(300) remarks?: string;
}

export class CompensationDto {
  @IsUUID() employeeId: string;
  @D() effectiveFrom: string;
  @IsIn(['MONTHLY', 'DAILY']) payBasis: string;
  @IsNumber() @Min(1) @Max(100_000_000) rate: number;
  @IsOptional() @IsInt() @Min(200) @Max(366) workDaysPerYear?: number;
  @IsOptional() @IsBoolean() minimumWageEarner?: boolean;
  @IsOptional() @IsBoolean() taxExempt?: boolean;
  @IsOptional() @IsIn(['BANK', 'CASH', 'CHECK']) payMethod?: string;
  @IsOptional() @IsString() @MaxLength(80) bankName?: string | null;
  @IsOptional() @IsString() @Matches(/^[0-9 -]{6,30}$/) bankAccount?: string | null;
  @IsIn(['HIRE', 'CORRECTION', 'SALARY_ADJUSTMENT', 'PROMOTION', 'REGULARIZATION', 'TRANSFER']) reason: string;
  @IsOptional() @IsString() @MaxLength(60) approvalRef?: string | null;
}

export class RunDto {
  @IsUUID() companyId: string;
  @IsIn(['REGULAR', 'THIRTEENTH_MONTH', 'OFF_CYCLE', 'FINAL_PAY']) kind: 'REGULAR' | 'THIRTEENTH_MONTH' | 'OFF_CYCLE' | 'FINAL_PAY';
  @D() periodStart: string;
  @D() periodEnd: string;
  @D() payDate: string;
  @IsOptional() @D() attendanceFrom?: string | null;
  @IsOptional() @D() attendanceTo?: string | null;
  @IsOptional() @IsArray() @ArrayMaxSize(5000) @IsUUID('all', { each: true }) employeeIds?: string[] | null;
}

export class AdjustmentDto {
  @IsUUID() employeeId: string;
  @IsUUID() componentId: string;
  @IsNumber() @Min(0.01) @Max(100_000_000) amount: number;
  @IsString() @MinLength(3) @MaxLength(300) remarks: string;
}

export class LoanDto {
  @IsOptional() @IsUUID() employeeId?: string;
  @IsIn(['SSS_SALARY', 'SSS_CALAMITY', 'PAGIBIG_MPL', 'PAGIBIG_CALAMITY', 'COMPANY', 'CASH_ADVANCE']) kind: string;
  @IsNumber() @Min(1) @Max(10_000_000) principal: number;
  @IsOptional() @IsNumber() @Min(1) totalPayable?: number;
  @IsNumber() @Min(1) amortization: number;
  @D() startDate: string;
  @IsOptional() @IsString() @MaxLength(40) externalRef?: string;
  @IsOptional() @IsString() @MaxLength(500) purpose?: string;
}

export class LoanActionDto {
  @IsIn(['HOLD', 'RESUME', 'PAYMENT', 'WAIVE']) action: 'HOLD' | 'RESUME' | 'PAYMENT' | 'WAIVE';
  @IsOptional() @IsNumber() @Min(0.01) amount?: number;
  @IsString() @MinLength(3) @MaxLength(500) remarks: string;
}

export class PlanDto {
  @IsString() @Matches(/^[A-Z0-9_-]{2,20}$/) code: string;
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsIn(['HMO', 'LIFE_INSURANCE', 'RETIREMENT', 'ALLOWANCE', 'OTHER']) kind: string;
  @IsOptional() @IsString() @MaxLength(100) provider?: string | null;
  @IsOptional() @IsUUID() companyId?: string | null;
  @IsOptional() @IsNumber() @Min(0) employerCost?: number | null;
  @IsOptional() @IsNumber() @Min(0) employeeShare?: number | null;
  @IsOptional() @IsNumber() @Min(0) dependentCost?: number | null;
  @IsInt() @Min(0) @Max(20) maxDependents: number;
  @IsOptional() @IsString() @MaxLength(300) eligibility?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

class DependentDto {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsString() @MaxLength(40) relationship: string;
  @IsOptional() @D() birthDate?: string;
}

export class EnrollDto {
  @IsUUID() planId: string;
  @IsUUID() employeeId: string;
  @D() startDate: string;
  @IsOptional() @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => DependentDto) dependents?: DependentDto[];
  @IsOptional() @IsString() @MaxLength(60) memberNo?: string;
}

export class EndDto {
  @D() endDate: string;
}
