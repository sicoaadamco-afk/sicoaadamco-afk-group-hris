import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsDateString, IsIn, IsInt, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const D = () => IsDateString({ strict: true });

export class ScheduleDto {
  @IsOptional() @IsUUID() companyId?: string | null;
  @IsString() @Matches(/^[A-Z0-9_-]{2,30}$/) code: string;
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsIn(['FIXED', 'SHIFT', 'FLEXIBLE']) kind: string;
  @IsObject() days: Record<'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun', { in: string; out: string; breakMinutes: number } | null>;
  @IsInt() @Min(0) @Max(120) graceMinutes: number;
  @IsOptional() @IsNumber() @Min(1) @Max(16) requiredHours?: number | null;
  @IsOptional() @Matches(HHMM) coreStart?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class AssignScheduleDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2000) @IsUUID('all', { each: true }) employeeIds: string[];
  @IsUUID() scheduleId: string;
  @D() effectiveFrom: string;
}

export class HolidayDto {
  @D() date: string;
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsIn(['REGULAR', 'SPECIAL_NON_WORKING', 'SPECIAL_WORKING', 'LOCAL']) kind: string;
  @IsOptional() @IsUUID() companyId?: string | null;
  @IsOptional() @IsUUID() locationId?: string | null;
}

export class PunchDto {
  @IsString() @MaxLength(30) employeeNo: string;
  @IsString() @MaxLength(40) at: string;
  @IsString() @MaxLength(10) kind: string;
  @IsOptional() @IsString() @MaxLength(60) deviceId?: string;
}

export class PunchBatchDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10000) @ValidateNested({ each: true }) @Type(() => PunchDto) rows: PunchDto[];
  @IsOptional() @IsString() @MaxLength(120) source?: string;
}

export class RecomputeDto {
  @D() from: string;
  @D() to: string;
  @IsOptional() @IsUUID() companyId?: string;
  @IsOptional() @IsArray() @IsUUID('all', { each: true }) employeeIds?: string[];
}

export class ValidatePeriodDto {
  @IsUUID() companyId: string;
  @D() from: string;
  @D() to: string;
  @IsOptional() @IsBoolean() reopen?: boolean;
}

export class AttendanceRequestDto {
  @IsOptional() @IsUUID() employeeId?: string;
  @IsIn(['CORRECTION', 'OVERTIME', 'OFFICIAL_BUSINESS', 'FIELD']) kind: string;
  @D() date: string;
  @IsOptional() @Matches(HHMM) timeIn?: string;
  @IsOptional() @Matches(HHMM) timeOut?: string;
  @IsOptional() @IsNumber() @Min(0.25) @Max(16) hours?: number;
  @IsString() @MinLength(5) @MaxLength(1000) reason: string;
}

export class LeaveTypeDto {
  @IsString() @Matches(/^[A-Z0-9_]{2,20}$/) code: string;
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @IsBoolean() paid: boolean;
  @IsNumber() @Min(0) @Max(365) annualCredits: number;
  @IsIn(['MONTHLY', 'ANNUAL', 'PER_EVENT']) accrual: string;
  @IsInt() @Min(0) @Max(120) eligibilityMonths: number;
  @IsOptional() @IsIn(['FEMALE', 'MALE', null]) gender?: string | null;
  @IsOptional() @IsNumber() @Min(0.5) @Max(365) maxDaysPerEvent?: number | null;
  @IsOptional() @IsNumber() @Min(0) @Max(60) documentAfterDays?: number | null;
  @IsBoolean() allowHalfDay: boolean;
  @IsBoolean() countsCalendarDays: boolean;
  @IsNumber() @Min(0) @Max(365) carryoverMax: number;
  @IsOptional() @IsInt() @Min(1) @Max(12) carryoverExpiryMonth?: number | null;
  @IsBoolean() convertibleToCash: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}

/** Multipart form: numbers and booleans arrive as strings. */
export class LeaveApplyDto {
  @IsOptional() @IsUUID() employeeId?: string;
  @IsUUID() leaveTypeId: string;
  @D() startDate: string;
  @D() endDate: string;
  @IsOptional() @Transform(({ value }) => (value === '' || value === 'null' ? null : value)) @IsIn(['AM', 'PM', null]) halfDay?: 'AM' | 'PM' | null;
  @IsString() @MinLength(3) @MaxLength(1000) reason: string;
}

export class LeaveAdjustDto {
  @IsUUID() employeeId: string;
  @IsUUID() leaveTypeId: string;
  @IsInt() @Min(2000) @Max(2100) year: number;
  @IsNumber() days: number;
  @IsString() @MinLength(5) @MaxLength(500) remarks: string;
}

export class RemarksDto {
  @IsOptional() @IsString() @MaxLength(1000) remarks?: string;
}
