import { IsEmail, IsString, Length, Matches, MaxLength, MinLength } from 'class-validator';

export const PASSWORD_MIN = 10;

export class StaffLoginDto {
  @IsEmail()
  @MaxLength(191)
  email: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password: string;
}

export class MfaVerifyDto {
  @IsString()
  challengeToken: string;

  @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code from your authenticator app' })
  code: string;
}

export class TotpCodeDto {
  @Matches(/^\d{6}$/, { message: 'Enter the 6-digit code from your authenticator app' })
  code: string;
}

export class ChangePasswordDto {
  @IsString()
  @MaxLength(200)
  currentPassword: string;

  @IsString()
  @MinLength(PASSWORD_MIN, { message: `Use at least ${PASSWORD_MIN} characters` })
  @MaxLength(200)
  newPassword: string;
}

export class CustomerLoginDto {
  @IsString()
  @Length(1, 64)
  username: string;

  @IsString()
  @MinLength(1)
  @MaxLength(200)
  password: string;
}

export class CustomerCodeRequestDto {
  @IsString()
  @Length(1, 64)
  username: string;
}

export class CustomerSetPasswordDto {
  @IsString()
  @Length(1, 64)
  username: string;

  @IsString()
  @Length(6, 6)
  code: string;

  @IsString()
  @MinLength(8, { message: 'Use at least 8 characters' })
  @MaxLength(200)
  password: string;
}
