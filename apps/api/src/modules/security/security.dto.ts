import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsEmail, IsEnum, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength, ValidateNested } from 'class-validator';

export class RoleAssignmentDto {
  @IsString() @MaxLength(40) roleCode: string;
  @IsEnum(['GROUP', 'COMPANY', 'DEPARTMENT', 'TEAM', 'SELF']) scope: 'GROUP' | 'COMPANY' | 'DEPARTMENT' | 'TEAM' | 'SELF';
  @IsOptional() @IsUUID() companyId?: string | null;
  @IsOptional() @IsUUID() departmentId?: string | null;
}

export class CreateUserDto {
  @IsEmail() @MaxLength(200) email: string;
  @IsString() @MinLength(2) @MaxLength(120) displayName: string;
  @IsOptional() @IsUUID() employeeId?: string | null;
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => RoleAssignmentDto) roles: RoleAssignmentDto[];
}

export class UpdateUserDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(120) displayName?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsUUID() employeeId?: string | null;
}

export class SetRolesDto {
  @IsArray() @ArrayMaxSize(20) @ValidateNested({ each: true }) @Type(() => RoleAssignmentDto) roles: RoleAssignmentDto[];
}

export class RoleDto {
  @Matches(/^[A-Z][A-Z0-9_]{1,39}$/) code: string;
  @IsString() @MinLength(2) @MaxLength(100) name: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsArray() @IsString({ each: true }) permissions: string[];
}

export class UpdateRoleDto {
  @IsOptional() @IsString() @MinLength(2) @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsArray() @IsString({ each: true }) permissions: string[];
}
