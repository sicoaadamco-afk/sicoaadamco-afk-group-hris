import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsDateString, IsEmail, IsIn, IsInt, IsISO8601, IsNumber, IsNumberString, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';

export class RequisitionDto {
  @IsUUID() companyId: string;
  @IsUUID() departmentId: string;
  @IsOptional() @IsUUID() positionId?: string | null;
  @IsString() @MinLength(2) @MaxLength(150) title: string;
  @IsIn(['NEW_POSITION', 'REPLACEMENT', 'ADDITIONAL', 'SEASONAL']) requestType: string;
  @IsInt() @Min(1) @Max(200) headcount: number;
  @IsOptional() @IsUUID() replacingEmployeeId?: string | null;
  @IsString() classification: string;
  @IsOptional() @IsUUID() locationId?: string | null;
  @IsOptional() @IsDateString({ strict: true }) targetStartDate?: string | null;
  @IsOptional() @IsNumberString() salaryMin?: string | null;
  @IsOptional() @IsNumberString() salaryMax?: string | null;
  @IsString() @MinLength(10) @MaxLength(2000) justification: string;
  @IsOptional() @IsString() @MaxLength(4000) qualifications?: string | null;
}

export class VacancyDto {
  @IsUUID() companyId: string;
  @IsUUID() departmentId: string;
  @IsOptional() @IsUUID() positionId?: string | null;
  @IsOptional() @IsUUID() locationId?: string | null;
  @IsString() @MinLength(2) @MaxLength(150) title: string;
  @IsOptional() @IsString() @MaxLength(6000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) qualifications?: string | null;
  @IsInt() @Min(1) @Max(200) openings: number;
  @IsString() classification: string;
  @IsOptional() @IsDateString({ strict: true }) postedAt?: string;
  @IsOptional() @IsDateString({ strict: true }) closesAt?: string | null;
}

export class VacancyUpdateDto {
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsOptional() @IsString() @MaxLength(6000) description?: string | null;
  @IsOptional() @IsString() @MaxLength(4000) qualifications?: string | null;
  @IsOptional() @IsInt() @Min(1) openings?: number;
  @IsOptional() @IsDateString({ strict: true }) closesAt?: string | null;
  @IsOptional() @IsIn(['OPEN', 'ON_HOLD', 'CLOSED', 'FILLED']) status?: 'OPEN' | 'ON_HOLD' | 'CLOSED' | 'FILLED';
}

export class ApplicantDto {
  @IsString() @MinLength(1) @MaxLength(80) firstName: string;
  @IsOptional() @IsString() @MaxLength(80) middleName?: string | null;
  @IsString() @MinLength(1) @MaxLength(80) lastName: string;
  @IsOptional() @IsEmail() email?: string | null;
  @IsOptional() @Matches(/^(\+63|0)9\d{9}$/, { message: 'mobile must be a PH mobile number' }) mobile?: string | null;
  @IsOptional() @IsString() @MaxLength(400) address?: string | null;
  @IsOptional() @IsDateString({ strict: true }) birthDate?: string | null;
  @IsString() @MaxLength(60) source: string;
  @IsOptional() @IsString() @MaxLength(120) referredBy?: string | null;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

export class ApplyDto {
  @IsUUID() vacancyId: string;
  @IsOptional() @IsUUID() applicantId?: string;
  @IsOptional() @ValidateNested() @Type(() => ApplicantDto) applicant?: ApplicantDto;
  @IsOptional() @IsDateString({ strict: true }) appliedAt?: string;
  @IsOptional() @IsBoolean() allowDuplicate?: boolean;
}

export class StatusDto {
  @IsIn(['APPLIED', 'INITIAL_SCREENING', 'FOR_INTERVIEW', 'FOR_ASSESSMENT', 'FOR_FINAL_INTERVIEW', 'REJECTED', 'WITHDRAWN']) status: string;
  @IsOptional() @IsString() @MaxLength(1000) remarks?: string;
}

export class BackgroundDto {
  @IsOptional() @IsIn(['PENDING', 'VERIFIED', 'ISSUE']) references?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  @IsOptional() @IsIn(['PENDING', 'VERIFIED', 'ISSUE']) employment?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  @IsOptional() @IsIn(['PENDING', 'VERIFIED', 'ISSUE']) education?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  @IsOptional() @IsIn(['PENDING', 'VERIFIED', 'ISSUE']) nbi?: 'PENDING' | 'VERIFIED' | 'ISSUE';
  @IsOptional() @IsString() @MaxLength(2000) notes?: string;
}

export class InterviewDto {
  @IsIn(['INITIAL', 'TECHNICAL', 'ASSESSMENT', 'FINAL']) kind: string;
  @IsISO8601() scheduledAt: string;
  @IsOptional() @IsString() @MaxLength(200) location?: string;
  @IsArray() @ArrayMaxSize(10) @IsUUID('all', { each: true }) interviewerIds: string[];
}

export class EvaluationDto {
  @IsObject() scores: Record<string, number>;
  @IsIn(['PROCEED', 'HOLD', 'DO_NOT_PROCEED']) recommendation: 'PROCEED' | 'HOLD' | 'DO_NOT_PROCEED';
  @IsOptional() @IsString() @MaxLength(2000) comments?: string;
}

class AllowanceDto {
  @IsString() @MaxLength(60) name: string;
  @IsNumber() @Min(0) amount: number;
}

export class OfferDto {
  @IsOptional() @IsUUID() positionId?: string | null;
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsNumber() @Min(1) monthlySalary: number;
  @IsOptional() @IsArray() @ValidateNested({ each: true }) @Type(() => AllowanceDto) allowances?: AllowanceDto[];
  @IsString() classification: string;
  @IsDateString({ strict: true }) startDate: string;
  @IsOptional() @IsDateString({ strict: true }) contractEndDate?: string | null;
}

export class OfferResponseDto {
  @IsBoolean() accepted: boolean;
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}

export class HireDto {
  @IsOptional() @IsUUID() supervisorId?: string | null;
  @IsOptional() @IsUUID() locationId?: string | null;
}

class TaskTemplateDto {
  @IsString() @MaxLength(200) title: string;
  @IsIn(['HR', 'IT', 'ADMIN', 'HIRING_DEPT', 'PAYROLL']) ownerGroup: 'HR' | 'IT' | 'ADMIN' | 'HIRING_DEPT' | 'PAYROLL';
  @IsInt() @Min(-60) @Max(180) dueDays: number;
}

export class TemplateDto {
  @IsString() @MinLength(3) @MaxLength(120) name: string;
  @IsOptional() @IsUUID() companyId?: string | null;
  @IsArray() @ArrayMaxSize(60) @ValidateNested({ each: true }) @Type(() => TaskTemplateDto) tasks: TaskTemplateDto[];
  @IsOptional() @IsBoolean() isActive?: boolean;
}

export class TaskDto {
  @IsIn(['DONE', 'NOT_APPLICABLE', 'PENDING']) status: 'DONE' | 'NOT_APPLICABLE' | 'PENDING';
  @IsOptional() @IsString() @MaxLength(500) remarks?: string;
}

export class AssetDto {
  @IsUUID() companyId: string;
  @Matches(/^[A-Z0-9][A-Z0-9-]{1,29}$/i) assetTag: string;
  @IsString() category: string;
  @IsString() @MinLength(2) @MaxLength(200) description: string;
  @IsOptional() @IsString() @MaxLength(100) serialNo?: string | null;
  @IsOptional() @IsNumberString() acquisitionCost?: string | null;
  @IsOptional() @IsString() @MaxLength(40) condition?: string;
}

export class AssetUpdateDto {
  @IsOptional() @IsString() @MaxLength(200) description?: string;
  @IsOptional() @IsString() @MaxLength(100) serialNo?: string | null;
  @IsOptional() @IsString() @MaxLength(40) condition?: string;
  @IsOptional() @IsIn(['AVAILABLE', 'IN_REPAIR', 'RETIRED', 'LOST']) status?: 'AVAILABLE' | 'IN_REPAIR' | 'RETIRED' | 'LOST';
}

export class IssueDto {
  @IsUUID() employeeId: string;
  @IsOptional() @IsDateString({ strict: true }) issuedAt?: string;
  @IsOptional() @IsDateString({ strict: true }) expectedReturn?: string | null;
  @IsOptional() @IsString() @MaxLength(500) remarks?: string;
}

export class ReturnDto {
  @IsOptional() @IsDateString({ strict: true }) returnedAt?: string;
  @IsString() @MaxLength(40) condition: string;
  @IsOptional() @IsBoolean() lost?: boolean;
  @IsOptional() @IsString() @MaxLength(500) remarks?: string;
}
