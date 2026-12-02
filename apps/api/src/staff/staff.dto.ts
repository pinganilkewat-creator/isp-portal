import { STAFF_ROLES, type StaffRole } from '@isp/shared';
import { IsBoolean, IsEmail, IsIn, IsOptional, IsString, Length, MaxLength, MinLength } from 'class-validator';
import { PASSWORD_MIN } from '../auth/dto';

export class CreateStaffDto {
  @IsEmail()
  @MaxLength(191)
  email: string;

  @IsString()
  @Length(2, 120)
  name: string;

  @IsIn(STAFF_ROLES)
  role: StaffRole;

  @IsString()
  @MinLength(PASSWORD_MIN, { message: `Use at least ${PASSWORD_MIN} characters` })
  @MaxLength(200)
  password: string;

  /** Required for the RESELLER role */
  @IsOptional()
  @IsString()
  resellerId?: string | null;

  /** Office this person works from */
  @IsOptional()
  @IsString()
  branchId?: string | null;

  @IsOptional()
  @IsString()
  customRoleId?: string | null;
}

export class UpdateStaffDto {
  @IsOptional()
  @IsString()
  resellerId?: string | null;

  /** A custom role id; null goes back to the built-in role's permissions */
  @IsOptional()
  @IsString()
  customRoleId?: string | null;

  @IsOptional()
  @IsString()
  branchId?: string | null;

  @IsOptional()
  @IsString()
  @Length(2, 120)
  name?: string;

  @IsOptional()
  @IsIn(STAFF_ROLES)
  role?: StaffRole;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class ResetPasswordDto {
  @IsString()
  @MinLength(PASSWORD_MIN, { message: `Use at least ${PASSWORD_MIN} characters` })
  @MaxLength(200)
  password: string;
}
