import {
  BadRequestException,
  Body,
  Controller,
  HttpCode,
  HttpStatus,
  Post,
  Req,
  UnauthorizedException,
  UseGuards,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import {
  IsEmail,
  IsString,
  MinLength,
  IsOptional,
  IsIn,
  IsBoolean,
  IsEnum,
  Matches,
  IsDateString,
} from 'class-validator';
import { Request } from 'express';
import { Role, LoginChannel } from '@prisma/client';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { TwoFactorService } from './two-factor.service';
import { TermsService } from '../terms/terms.service';
import * as otplib from 'otplib';
import { CurrentUser } from '../common/current-user.decorator';

// Roles the self-service signup may choose. ADMIN (and any future privileged
// role) is deliberately excluded so nobody can register as an admin.
const PUBLIC_SIGNUP_ROLES = [
  Role.CREATOR,
  Role.MODEL,
  Role.PHOTOGRAPHER,
  Role.BRAND,
];

class RegisterDto {
  @IsEmail()
  email: string;

  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]+$/, {
    message: 'Password must contain uppercase, lowercase, number, and special character',
  })
  password: string;

  @IsString()
  @MinLength(1)
  name: string;

  // Age gating: users must be 18+ to transact on Kolab.
  @IsOptional()
  @IsDateString()
  dateOfBirth?: string;

  @IsOptional()
  @IsIn(PUBLIC_SIGNUP_ROLES)
  role?: Role;

  @IsOptional()
  @IsString()
  location?: string;

  // Must explicitly accept Terms of Service and Privacy Policy.
  @IsBoolean()
  acceptTerms: boolean;

  @IsOptional()
  @IsString()
  captchaToken?: string; // CAPTCHA token for signup too
}

class LoginDto {
  @IsEmail()
  email: string;

  @IsString()
  password: string;

  @IsOptional()
  @IsString()
  twoFactorCode?: string;

  @IsOptional()
  @IsString()
  recoveryCode?: string;

  @IsOptional()
  @IsString()
  captchaToken?: string; // CAPTCHA after threshold
}

class RefreshDto {
  @IsString()
  refreshToken: string;
}

class LogoutDto {
  @IsString()
  @IsOptional()
  refreshToken?: string;
}

class ChangePasswordDto {
  @IsString()
  currentPassword: string;

  @IsString()
  @MinLength(8)
  @Matches(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]+$/, {
    message: 'Password must contain uppercase, lowercase, number, and special character',
  })
  newPassword: string;
}

class RequestResetDto {
  @IsEmail()
  email: string;
}

class ResetPasswordDto {
  @IsString()
  token: string;

  @IsString()
  @MinLength(8)
  newPassword: string;
}

class VerifyEmailDto {
  @IsString()
  token: string;
}

class VerifyLoginOtpDto {
  @IsString()
  challengeId: string;

  @IsString()
  @Matches(/^\d{6}$/)
  code: string;
}

class ResendLoginOtpDto {
  @IsString()
  challengeId: string;
}

class LoginOtpSettingsDto {
  @IsBoolean()
  enabled: boolean;

  @IsEnum(LoginChannel)
  channel: LoginChannel;

  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9\s\-()]{7,20}$/)
  phone?: string;
}

class RequestEmailChangeDto {
  @IsEmail()
  email: string;
}

class ConfirmEmailChangeDto {
  @IsString()
  token: string;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private authService: AuthService,
    private twoFactor: TwoFactorService,
    private terms: TermsService,
    private config: ConfigService,
  ) {}

  @ApiOperation({ summary: 'Register a new account (requires terms acceptance + 18+)' })
  @ApiResponse({ status: 201, description: 'Account created, tokens returned' })
  @Post('register')
  async register(@Body() dto: RegisterDto, @Req() req: Request) {
    if (!dto.acceptTerms) {
      throw new BadRequestException({
        code: 'TERMS_NOT_ACCEPTED',
        message: 'You must accept the Terms of Service and Privacy Policy to register.',
        version: this.terms.currentVersion,
        acceptUrl: '/api/terms/accept',
      });
    }

    if (dto.dateOfBirth) {
      const dob = new Date(dto.dateOfBirth);
      const ageMs = Date.now() - dob.getTime();
      const ageYears = ageMs / (1000 * 60 * 60 * 24 * 365.25);
      if (ageYears < 18) {
        throw new BadRequestException({
          code: 'UNDERAGE',
          message: 'You must be 18 or older to create a Kolab account.',
        });
      }
    }

    return this.authService.register({
      email: dto.email,
      password: dto.password,
      name: dto.name,
      dateOfBirth: dto.dateOfBirth,
      role: dto.role,
      location: dto.location,
      acceptTerms: dto.acceptTerms,
      captchaToken: dto.captchaToken,
      ip: req.ip,
      userAgent: req.headers['user-agent'],
    });
  }

  @ApiOperation({ summary: 'Log in' })
  @ApiResponse({ status: 200, description: 'Access + refresh tokens' })
  @Post('login')
  @HttpCode(HttpStatus.OK)
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.authService.login(
      dto.email,
      dto.password,
      dto.twoFactorCode,
      dto.recoveryCode,
      dto.captchaToken,
      req.ip,
      req.headers['user-agent'],
    );
  }

  @ApiOperation({ summary: 'Complete login with the emailed/texted one-time code' })
  @Post('login/verify')
  @HttpCode(HttpStatus.OK)
  verifyLoginOtp(@Body() dto: VerifyLoginOtpDto, @Req() req: Request) {
    return this.authService.verifyLoginOtp(dto.challengeId, dto.code, req.ip, req.headers['user-agent']);
  }

  @ApiOperation({ summary: 'Resend the login one-time code' })
  @Post('login/resend')
  @HttpCode(HttpStatus.OK)
  resendLoginOtp(@Body() dto: ResendLoginOtpDto) {
    return this.authService.resendLoginOtp(dto.challengeId);
  }

  @ApiOperation({ summary: 'Enable or disable email/SMS login verification' })
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('login/otp-settings')
  @HttpCode(HttpStatus.OK)
  setLoginOtp(@CurrentUser('id') userId: string, @Body() dto: LoginOtpSettingsDto) {
    return this.authService.setLoginOtp(userId, dto.enabled, dto.channel, dto.phone);
  }

  @ApiOperation({ summary: 'Rotate an expired access token' })
  @ApiResponse({ status: 200, description: 'New token pair' })
  @Post('refresh')
  @HttpCode(HttpStatus.OK)
  refresh(@Body() dto: RefreshDto, @Req() req: Request) {
    return this.authService.refresh(dto.refreshToken, req.ip, req.headers['user-agent']);
  }

  @Post('logout')
  @HttpCode(HttpStatus.OK)
  logout(@Body() dto: LogoutDto) {
    return dto.refreshToken
      ? this.authService.logout(dto.refreshToken)
      : { success: true };
  }

  @Post('request-password-reset')
  @HttpCode(HttpStatus.OK)
  requestPasswordReset(@Body() dto: RequestResetDto, @Req() req: Request) {
    return this.authService.requestPasswordReset(dto.email, req.ip, req.headers['user-agent']);
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  resetPassword(@Body() dto: ResetPasswordDto, @Req() req: Request) {
    return this.authService.resetPassword(dto.token, dto.newPassword, req.ip, req.headers['user-agent']);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('change-password')
  @HttpCode(HttpStatus.OK)
  changePassword(@CurrentUser('id') userId: string, @Body() dto: ChangePasswordDto, @Req() req: Request) {
    return this.authService.changePassword(userId, dto.currentPassword, dto.newPassword, req.ip, req.headers['user-agent']);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('2fa/setup')
  @HttpCode(HttpStatus.OK)
  async setup2fa(@CurrentUser('id') userId: string, @CurrentUser() user: any) {
    const { secret, otpauth, recoveryCodes } = this.twoFactor.enable(
      this.config.get('APP_NAME') || 'Kolab',
      user?.email,
    );
    // Return recovery codes ONCE — they are shown to the user and then hashed/stored.
    return { secret, otpauth, recoveryCodes };
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('2fa/enable')
  @HttpCode(HttpStatus.OK)
  async enable2fa(
    @CurrentUser('id') userId: string,
    @Body() dto: { secret: string; code: string; recoveryCodes: string[] },
  ) {
    // Verify TOTP code before enabling (sync, no DB needed).
    const ok = otplib.authenticator.verify({ token: dto.code, secret: dto.secret });
    if (!ok) throw new UnauthorizedException('Invalid 2FA code');

    // Store hashed recovery codes before enabling 2FA.
    await this.twoFactor.storeRecoveryCodes(userId, dto.recoveryCodes);

    await this.authService.setTwoFactorEnabled(userId, dto.secret, true);
    return { success: true };
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('2fa/disable')
  @HttpCode(HttpStatus.OK)
  async disable2fa(@CurrentUser('id') userId: string, @Body() dto: { code: string }) {
    const user = await this.authService.findById(userId);
    if (!user?.twoFactorSecret) {
      throw new BadRequestException('2FA is not enabled');
    }
    const ok = this.twoFactor.verifySync(user.twoFactorSecret, dto.code);
    if (!ok) throw new UnauthorizedException('Invalid 2FA code');
    await this.authService.setTwoFactorEnabled(userId, null, false);
    await this.twoFactor.clearRecoveryCodes(userId);
    return { success: true };
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('verify-email')
  @HttpCode(HttpStatus.OK)
  verifyEmail(@CurrentUser('id') userId: string, @Body() dto: VerifyEmailDto, @Req() req: Request) {
    return this.authService.verifyEmail(userId, dto.token, req.ip, req.headers['user-agent']);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @Post('logout-all')
  @HttpCode(HttpStatus.OK)
  logoutAll(@CurrentUser('id') userId: string) {
    return this.authService.logoutAll(userId);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Request email change (verification sent to new email)' })
  @Post('request-email-change')
  @HttpCode(HttpStatus.OK)
  async requestEmailChange(
    @CurrentUser('id') userId: string,
    @Body() dto: RequestEmailChangeDto,
    @Req() req: Request,
  ) {
    return this.authService.requestEmailChange(userId, dto.email, req.ip, req.headers['user-agent']);
  }

  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOperation({ summary: 'Confirm email change with verification token' })
  @Post('confirm-email-change')
  @HttpCode(HttpStatus.OK)
  async confirmEmailChange(
    @CurrentUser('id') userId: string,
    @Body() dto: ConfirmEmailChangeDto,
    @Req() req: Request,
  ) {
    return this.authService.confirmEmailChange(userId, dto.token);
  }
}
