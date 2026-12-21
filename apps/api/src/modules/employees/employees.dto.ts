import { Type } from 'class-transformer';
import { IsDateString, IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';

const PH_MOBILE = /^(\+63|0)9\d{9}$/;

export class PersonalDto {
  @IsString() @MinLength(1) @MaxLength(80) firstName: string;
  @IsOptional() @IsString() @MaxLength(80) middleName?: string | null;
  @IsString() @MinLength(1) @MaxLength(80) lastName: string;
  @IsOptional() @IsString() @MaxLength(10) suffix?: string | null;
  @IsOptional() @IsDateString({ strict: true }) birthDate?: string | null;
  @IsOptional() @IsString() @MaxLength(20) gender?: string | null;
  @IsOptional() @IsString() @MaxLength(20) civilStatus?: string | null;
  @IsOptional() @IsEmail() @MaxLength(200) email?: string | null;
  @IsOptional() @Matches(PH_MOBILE, { message: 'mobile must be a PH mobile number, e.g. 09171234567' }) mobile?: string | null;
  @IsOptional() @IsString() @MaxLength(400) address?: string | null;
  @IsOptional() @IsString() @MaxLength(120) emergencyName?: string | null;
  @IsOptional() @IsString() @MaxLength(60) emergencyRelation?: string | null;
  @IsOptional() @IsString() @MaxLength(30) emergencyPhone?: string | null;
}

export class GovIdsDto {
  @IsOptional() @Matches(/^\d{2}-?\d{7}-?\d$/, { message: 'SSS number format: 34-1234567-8' }) sss?: string | null;
  @IsOptional() @Matches(/^\d{2}-?\d{9}-?\d$/, { message: 'PhilHealth number format: 12-345678901-2' }) philhealth?: string | null;
  @IsOptional() @Matches(/^\d{4}-?\d{4}-?\d{4}$/, { message: 'Pag-IBIG MID format: 1234-5678-9012' }) pagibig?: string | null;
  @IsOptional() @Matches(/^\d{3}-?\d{3}-?\d{3}(-?\d{3,5})?$/, { message: 'TIN format: 123-456-789-000' }) tin?: string | null;
}

export class EmploymentDto {
  @IsUUID() companyId: string;
  @IsUUID() departmentId: string;
  @IsOptional() @IsUUID() locationId?: string | null;
  @IsOptional() @IsUUID() positionId?: string | null;
  @IsOptional() @IsUUID() supervisorId?: string | null;
  @IsOptional() @IsUUID() salaryGradeId?: string | null;
  @IsString() @MaxLength(40) classification: string;
  @IsString() @MaxLength(40) status: string;
  @IsDateString({ strict: true }) dateHired: string;
  @IsOptional() @IsDateString({ strict: true }) regularizationDate?: string | null;
  @IsOptional() @IsDateString({ strict: true }) contractEndDate?: string | null;
}

export class CreateEmployeeDto {
  @ValidateNested() @Type(() => PersonalDto) personal: PersonalDto;
  @ValidateNested() @Type(() => EmploymentDto) employment: EmploymentDto;
  @IsOptional() @ValidateNested() @Type(() => GovIdsDto) govIds?: GovIdsDto;
}

export class UpdatePersonalDto extends PersonalDto {
  @IsInt() version: number;
}

/** Controlled fields: changes go through maker–checker approval. */
export class EmploymentChangeDto {
  @IsOptional() @IsUUID() companyId?: string;
  @IsOptional() @IsUUID() departmentId?: string;
  @IsOptional() @IsUUID() locationId?: string | null;
  @IsOptional() @IsUUID() positionId?: string | null;
  @IsOptional() @IsUUID() supervisorId?: string | null;
  @IsOptional() @IsUUID() salaryGradeId?: string | null;
  @IsOptional() @IsString() @MaxLength(40) classification?: string;
  @IsOptional() @IsString() @MaxLength(40) status?: string;
  @IsOptional() @IsDateString({ strict: true }) regularizationDate?: string | null;
  @IsOptional() @IsDateString({ strict: true }) contractEndDate?: string | null;
  @IsOptional() @IsDateString({ strict: true }) separationDate?: string | null;
}

export class CreateChangeRequestDto {
  @IsIn(['EMPLOYMENT', 'GOV_IDS']) changeType: 'EMPLOYMENT' | 'GOV_IDS';
  @IsOptional() @IsString() @MaxLength(40) movementType?: string;
  @IsOptional() @IsDateString({ strict: true }) effectiveDate?: string;
  @IsOptional() @ValidateNested() @Type(() => EmploymentChangeDto) employment?: EmploymentChangeDto;
  @IsOptional() @ValidateNested() @Type(() => GovIdsDto) govIds?: GovIdsDto;
  @IsString() @MinLength(5) @MaxLength(1000) reason: string;
}

export class DecisionDto {
  @IsOptional() @IsString() @MaxLength(1000) remarks?: string;
}

export class RejectDto {
  @IsString() @MinLength(5) @MaxLength(1000) remarks: string;
}
