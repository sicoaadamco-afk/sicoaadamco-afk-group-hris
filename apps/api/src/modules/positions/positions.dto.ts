import { IsBoolean, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, Min, MinLength } from 'class-validator';

export class PositionDto {
  @IsUUID() companyId: string;
  @IsUUID() departmentId: string;
  @Matches(/^[A-Z0-9][A-Z0-9_-]{0,19}$/) code: string;
  @IsString() @MinLength(2) @MaxLength(150) title: string;
  @IsOptional() @IsString() @MaxLength(60) jobClassification?: string;
  @IsOptional() @IsUUID() salaryGradeId?: string | null;
  @IsOptional() @IsUUID() reportsToId?: string | null;
  @IsInt() @Min(0) approvedHeadcount: number;
  @IsOptional() @IsString() @MaxLength(4000) description?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
}
