import { IsBoolean, IsEnum, IsInt, IsNumberString, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';

const CODE = /^[A-Z0-9][A-Z0-9_-]{0,19}$/;

export class CompanyDto {
  @Matches(CODE, { message: 'code must be 1-20 uppercase letters, digits, - or _' }) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsOptional() @IsString() @MaxLength(200) legalName?: string;
  @IsEnum(['PARENT', 'SUBSIDIARY']) type: 'PARENT' | 'SUBSIDIARY';
  @IsOptional() @IsUUID() parentId?: string | null;
  @IsOptional() @IsString() @MaxLength(200) industry?: string;
  @IsOptional() @IsString() @MaxLength(30) tin?: string;
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class DivisionDto {
  @IsUUID() companyId: string;
  @Matches(CODE) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class DepartmentDto {
  @IsUUID() companyId: string;
  @IsOptional() @IsUUID() divisionId?: string | null;
  @IsOptional() @IsUUID() parentId?: string | null;
  @Matches(CODE) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsOptional() @IsUUID() headEmployeeId?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export const LOCATION_TYPES = ['HEAD_OFFICE', 'BRANCH', 'WAREHOUSE', 'MANUFACTURING', 'SERVICE_CENTER', 'FARM', 'LABORATORY', 'FIELD', 'OTHER'] as const;

export class LocationDto {
  @IsUUID() companyId: string;
  @Matches(CODE) code: string;
  @IsString() @MinLength(2) @MaxLength(150) name: string;
  @IsEnum(LOCATION_TYPES) type: (typeof LOCATION_TYPES)[number];
  @IsOptional() @IsString() @MaxLength(300) address?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class SalaryGradeDto {
  @Matches(CODE) code: string;
  @IsString() @MaxLength(100) name: string;
  @IsInt() @Min(1) level: number;
  @IsOptional() @IsNumberString() minMonthly?: string | null;
  @IsOptional() @IsNumberString() maxMonthly?: string | null;
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export const LOOKUP_CATEGORIES = ['EMPLOYMENT_CLASSIFICATION', 'EMPLOYMENT_STATUS', 'CIVIL_STATUS', 'GENDER', 'MOVEMENT_TYPE', 'SEPARATION_TYPE'] as const;

export class LookupDto {
  @IsEnum(LOOKUP_CATEGORIES) category: (typeof LOOKUP_CATEGORIES)[number];
  @Matches(CODE) code: string;
  @IsString() @MaxLength(100) label: string;
  @IsOptional() @IsInt() sortOrder?: number;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsObject() meta?: Record<string, unknown>;
}

export class DocumentTypeDto {
  @Matches(CODE) code: string;
  @IsString() @MaxLength(120) name: string;
  @IsString() @MaxLength(60) category: string;
  @IsOptional() @IsBoolean() requiredFor201?: boolean;
  @IsOptional() @IsBoolean() hasExpiry?: boolean;
  @IsOptional() @IsBoolean() isSensitive?: boolean;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() sortOrder?: number;
}
