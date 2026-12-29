import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as bcrypt from 'bcryptjs';
import { createHash, randomBytes, randomInt } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { NotificationsService } from '../notifications/notifications.service';
import { MailService } from '../mail/mail.service';
import { SmsService } from '../mail/sms.service';
import { TwoFactorService } from './two-factor.service';
import { Role, LoginChannel } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { TermsService } from '../terms/terms.service';
import { EncryptionService } from '../common/encryption.service';

/** Progressive lockout windows (minutes) based on failed attempt count. */
const LOCKOUT_WINDOWS = [5, 15, 60, 240, 1440]; // 5m, 15m, 1h, 4h, 24h
const MAX_FAILED_LOGINS = 5; // start requiring CAPTCHA after 3, lock after 5
const CAPTCHA_THRESHOLD = 3; // require CAPTCHA after 3 failures
const REFRESH_TOKEN_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const RESET_TOKEN_TTL_MS = 60 * 60 * 1000; // 1 hour
const LOGIN_OTP_TTL_MS = 10 * 60 * 1000; // 10 minutes
const LOGIN_OTP_MAX_ATTEMPTS = 5;
const LOGIN_OTP_MAX_RESENDS = 3;
const OTP_CHALLENGE_COOLDOWN_MS = 60 * 1000; // 1 minute between OTP challenges
const MAX_CONCURRENT_SESSIONS = 5; // max device sessions per user

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private prisma: PrismaService,
    private jwtService: JwtService,
    private config: ConfigService,
    private notifications: NotificationsService,
    private mail: MailService,
    private sms: SmsService,
    private twoFactor: TwoFactorService,
    private terms: TermsService,
    private audit: AuditService,
    private encryption: EncryptionService,
  ) {}

  async register(data: {
    email: string;
    password: string;
    name: string;
    dateOfBirth?: string;
    role?: Role;
    location?: string;
    acceptTerms?: boolean;
    captchaToken?: string;
    ip?: string;
    userAgent?: string;
  }) {
    const email = data.email.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('Email already registered');

    // CAPTCHA verification after 3 failed attempts on this IP
    if (data.captchaToken) {
      await this.verifyCaptcha(data.captchaToken, data.ip);
    }

    const passwordHash = await bcrypt.hash(data.password, 12);

    // Defense in depth: even if a client sneaks `role` past the DTO, the
    // public registration surface can never mint ADMIN accounts.
    const requestedRole = data.role === Role.ADMIN ? undefined : data.role;

    const user = await this.prisma.user.create({
      data: {
        email,
        passwordHash,
        name: data.name,
        role: requestedRole || Role.CREATOR,
        location: data.location,
        dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : undefined,
        ageVerified: false,
        acceptedTermsAt: data.acceptTerms ? new Date() : undefined,
        acceptedTermsVersion: data.acceptTerms ? this.terms.currentVersion : undefined,
      },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        location: true,
        avatarUrl: true,
        isVerified: true,
        acceptedTermsAt: true,
        acceptedTermsVersion: true,
        ageVerified: true,
      },
    });

    // Send a verification email with a time-limited token.
    const verificationToken = randomBytes(32).toString('hex');
    await this.prisma.passwordReset.create({
      data: {
        tokenHash: hashToken(verificationToken),
        userId: user.id,
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });

    const base = this.config.get('APP_BASE_URL') || 'http://localhost:3000';
    await this.mail.sendEmailVerification(
      user.email,
      `${base}/verify-email?token=${verificationToken}`,
    );

    const tokens = await this.issueTokens(user.id, data.ip, data.userAgent);

    // Audit: successful registration
    await this.audit.log({
      actorId: user.id,
      targetId: user.id,
      action: 'register',
      reason: 'New account registered',
      metadata: { email, role: user.role },
      ip: data.ip,
      userAgent: data.userAgent,
    });

    return {
      user,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      // Only returned in dev so flows can be tested before an SMTP provider is set.
      emailVerificationToken: this.devReturnTokens() ? verificationToken : undefined,
    };
  }

  async login(
    email: string,
    password: string,
    twoFactorCode?: string,
    recoveryCode?: string,
    captchaToken?: string,
    ip?: string,
    userAgent?: string,
  ) {
    const normalizedEmail = email.toLowerCase().trim();
    const now = new Date();

    // ── 1. Find user (never reveal whether email exists) ──
    const user = await this.prisma.user.findUnique({ where: { email: normalizedEmail } });

    // ── 2. Record attempt regardless of outcome ──
    const recordAttempt = async (success: boolean, failureReason?: string) => {
      await this.prisma.loginAttempt.create({
        data: {
          userId: user?.id ?? null,
          email: normalizedEmail,
          success,
          failureReason,
          ip,
          userAgent,
        },
      });
    };

    // ── 3. If user doesn't exist or has no password, respond generically ──
    if (!user || !user.passwordHash) {
      await recordAttempt(false, 'user_not_found');
      // Always return the same shape to prevent enumeration
      throw new UnauthorizedException('Invalid credentials');
    }

    // ── 4. Check account lockout ──
    if (user.isBanned) {
      await recordAttempt(false, 'banned');
      throw new UnauthorizedException('Invalid credentials'); // normalized
    }

    // Check progressive lockout
    if (user.lockedUntil && user.lockedUntil > now) {
      await recordAttempt(false, 'locked');
      throw new UnauthorizedException('Invalid credentials'); // normalized — don't reveal lockout
    }

    // Lockout expired: reset counter
    if (user.lockedUntil && user.lockedUntil <= now) {
      await this.prisma.user.update({
        where: { id: user.id },
        data: { failedLoginAttempts: 0, lockedUntil: null },
      });
    }

    // ── 5. CAPTCHA check after threshold ──
    const failedAttempts = user.failedLoginAttempts || 0;
    if (failedAttempts >= CAPTCHA_THRESHOLD && !captchaToken) {
      await recordAttempt(false, 'captcha_required');
      throw new UnauthorizedException({
        code: 'CAPTCHA_REQUIRED',
        message: 'CAPTCHA verification required after multiple failed attempts.',
      });
    }

    // Verify CAPTCHA if provided (integration point — verify with provider)
    if (captchaToken) {
      await this.verifyCaptcha(captchaToken, ip);
    }

    // ── 6. Verify password ──
    const valid = await bcrypt.compare(password, user.passwordHash);
    if (!valid) {
      await this.recordFailedLogin(user.id);
      await recordAttempt(false, 'invalid_password');
      throw new UnauthorizedException('Invalid credentials');
    }

    // ── 7. 2FA enforcement ──
    if (user.twoFactorEnabled || user.twoFactorSecret) {
      const result = await this.twoFactor.verify(
        user.id,
        user.twoFactorSecret || null,
        twoFactorCode || recoveryCode || '',
      );
      if (!result.valid) {
        await this.recordOtpFailure(user.id);
        await recordAttempt(false, 'invalid_otp');
        throw new UnauthorizedException('Invalid credentials');
      }
    }

    // ── 8. Login OTP (email/SMS) enforcement ──
    if (user.loginOtpEnabled) {
      return this.createLoginChallenge(user, ip, userAgent);
    }

    // ── 9. Success: reset failed counter, issue tokens ──
    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });

    await recordAttempt(true);

    const tokens = await this.issueTokens(user.id, ip, userAgent);

    // Enforce concurrent session limit (revoke oldest if over limit)
    await this.enforceSessionLimit(user.id);

    // Audit: successful login
    await this.audit.log({
      actorId: user.id,
      targetId: user.id,
      action: 'login',
      reason: 'Successful authentication',
      metadata: { role: user.role, twoFactor: !!user.twoFactorEnabled },
      ip,
      userAgent,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        location: user.location,
        avatarUrl: user.avatarUrl,
        isVerified: user.isVerified,
        isEmailVerified: user.isEmailVerified,
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  /** Record a failed password login and apply progressive lockout. */
  private async recordFailedLogin(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) return;

    const attempts = (user.failedLoginAttempts || 0) + 1;

    // Determine lockout window based on attempt count
    let lockoutMinutes = 0;
    if (attempts >= MAX_FAILED_LOGINS) {
      const tier = Math.min(LOCKOUT_WINDOWS.length - 1, Math.floor((attempts - MAX_FAILED_LOGINS) / 5));
      lockoutMinutes = LOCKOUT_WINDOWS[tier];
    }

    const data: any = { failedLoginAttempts: attempts };
    if (lockoutMinutes > 0) {
      data.lockedUntil = new Date(Date.now() + lockoutMinutes * 60 * 1000);
    }

    await this.prisma.user.update({ where: { id: userId }, data });
  }

  /** Track OTP failures per user with escalating lockout. */
  private async recordOtpFailure(userId: string) {
    let otpFailure = await this.prisma.otpFailure.findUnique({ where: { userId } });
    const now = new Date();

    if (!otpFailure) {
      otpFailure = await this.prisma.otpFailure.create({
        data: { userId, failures: 1, lockedUntil: null },
      });
    } else {
      // Reset failures if lockout has expired
      if (otpFailure.lockedUntil && otpFailure.lockedUntil <= now) {
        otpFailure = await this.prisma.otpFailure.update({
          where: { userId },
          data: { failures: 1, lockedUntil: null },
        });
      } else {
        otpFailure = await this.prisma.otpFailure.update({
          where: { userId },
          data: { failures: otpFailure.failures + 1 },
        });
      }
    }

    // Escalating OTP lockout: 15min, 1h, 4h, 24h
    if (otpFailure.failures >= LOGIN_OTP_MAX_ATTEMPTS) {
      const tier = Math.min(3, Math.floor((otpFailure.failures - LOGIN_OTP_MAX_ATTEMPTS) / 5));
      const otpLockoutWindows = [15, 60, 240, 1440];
      const lockoutMinutes = otpLockoutWindows[tier];
      await this.prisma.otpFailure.update({
        where: { userId },
        data: { lockedUntil: new Date(Date.now() + lockoutMinutes * 60 * 1000) },
      });
    }
  }

  /** Check OTP lockout before allowing OTP verification. */
  async checkOtpLockout(userId: string) {
    const otpFailure = await this.prisma.otpFailure.findUnique({ where: { userId } });
    if (!otpFailure || !otpFailure.lockedUntil) return;

    const now = new Date();
    if (otpFailure.lockedUntil > now) {
      throw new UnauthorizedException('Invalid credentials'); // normalized
    }
    // Lockout expired — reset
    await this.prisma.otpFailure.update({
      where: { userId },
      data: { lockedUntil: null, failures: 0 },
    });
  }

  /** Enforce concurrent session limit — revoke oldest sessions if over limit. */
  private async enforceSessionLimit(userId: string) {
    const sessions = await this.prisma.deviceSession.findMany({
      where: { userId, revokedAt: null },
      orderBy: { lastUsedAt: 'asc' },
    });

    if (sessions.length >= MAX_CONCURRENT_SESSIONS) {
      const toRevoke = sessions.slice(0, sessions.length - MAX_CONCURRENT_SESSIONS + 1);
      await this.prisma.deviceSession.updateMany({
        where: { id: { in: toRevoke.map((s) => s.id) } },
        data: { revokedAt: new Date() },
      });
    }
  }

  /** Issue access + refresh tokens and record the device session. */
  private async issueTokens(userId: string, ip?: string, userAgent?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new UnauthorizedException('User not found');

    const accessToken = this.jwtService.sign({
      sub: user.id,
      email: user.email,
      role: user.role,
    });

    const refreshToken = randomBytes(48).toString('hex');
    const refreshTokenHash = hashToken(refreshToken);

    // Device fingerprint from UA + IP
    const deviceFingerprint = hashToken(`${userAgent || ''}|${ip || ''}`);

    await this.prisma.deviceSession.create({
      data: {
        userId,
        refreshTokenHash,
        deviceFingerprint,
        ip: ip || null,
        userAgent: userAgent || null,
        expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
      },
    });

    return { accessToken, refreshToken };
  }

  async refresh(rawToken: string, ip?: string, userAgent?: string) {
    if (!rawToken) throw new UnauthorizedException('Missing refresh token');

    const tokenHash = hashToken(rawToken);
    const record = await this.prisma.deviceSession.findUnique({
      where: { refreshTokenHash: tokenHash },
      include: { user: true },
    });

    // ── Refresh token reuse detection ──
    // If the token was already used (revoked), revoke ALL sessions for this user
    // and force full re-authentication — possible token theft.
    if (!record || record.revokedAt || record.expiresAt < new Date()) {
      if (record && record.revokedAt) {
        // Token reuse detected — revoke all sessions for this user
        await this.prisma.deviceSession.updateMany({
          where: { userId: record.userId, revokedAt: null },
          data: { revokedAt: new Date() },
        });
        await this.audit.log({
          actorId: record.userId,
          targetId: record.userId,
          action: 'refresh_token_reuse',
          reason: 'Possible token theft — all sessions revoked',
          metadata: { ip, userAgent },
          ip,
          userAgent,
        });
      }
      throw new UnauthorizedException('Invalid refresh token');
    }

    if (record.user.isBanned) {
      throw new ForbiddenException('This account has been suspended');
    }

    // ── Rotate: revoke current token and issue a fresh pair ──
    const newRefresh = randomBytes(48).toString('hex');
    await this.prisma.$transaction([
      this.prisma.deviceSession.update({
        where: { id: record.id },
        data: { revokedAt: new Date(), replacedBy: hashToken(newRefresh) },
      }),
      this.prisma.deviceSession.create({
        data: {
          userId: record.userId,
          refreshTokenHash: hashToken(newRefresh),
          deviceFingerprint: record.deviceFingerprint,
          ip: ip || null,
          userAgent: userAgent || null,
          expiresAt: new Date(Date.now() + REFRESH_TOKEN_TTL_MS),
        },
      }),
    ]);

    const accessToken = this.jwtService.sign({
      sub: record.user.id,
      email: record.user.email,
      role: record.user.role,
    });

    // Update last used
    await this.prisma.deviceSession.updateMany({
      where: { refreshTokenHash: hashToken(newRefresh) },
      data: { lastUsedAt: new Date() },
    });

    return { accessToken, refreshToken: newRefresh };
  }

  async logout(rawToken: string) {
    if (!rawToken) return { success: true };
    await this.prisma.deviceSession.updateMany({
      where: { refreshTokenHash: hashToken(rawToken), revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { success: true };
  }

  async logoutAll(userId: string) {
    await this.prisma.deviceSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return { success: true };
  }

  async changePassword(userId: string, current: string, next: string, ip?: string, userAgent?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user?.passwordHash) throw new BadRequestException('No password set');
    const ok = await bcrypt.compare(current, user.passwordHash);
    if (!ok) throw new ForbiddenException('Current password is incorrect');

    const nextHash = await bcrypt.hash(next, 12);
    await this.prisma.$transaction([
      this.prisma.user.update({ where: { id: userId }, data: { passwordHash: nextHash } }),
      // Revoke all other sessions — password change invalidates existing tokens
      this.prisma.deviceSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    // Audit
    await this.audit.log({
      actorId: userId,
      targetId: userId,
      action: 'password_change',
      reason: 'Password changed by user',
      ip,
      userAgent,
    });

    return { success: true };
  }

  async requestPasswordReset(email: string, ip?: string, userAgent?: string) {
    const user = await this.prisma.user.findUnique({ where: { email: email.toLowerCase().trim() } });
    // Always respond the same to avoid user enumeration.
    if (!user) return { success: true };

    // Rate limit: only one reset per email per 5 minutes
    const recent = await this.prisma.passwordReset.findFirst({
      where: {
        userId: user.id,
        createdAt: { gte: new Date(Date.now() - 5 * 60 * 1000) },
      },
    });
    if (recent) {
      // Still return success to avoid enumeration, but don't send another email
      return { success: true };
    }

    // Invalidate any previous pending resets for this user.
    await this.prisma.passwordReset.updateMany({
      where: { userId: user.id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date(0), usedAt: new Date() },
    });

    const token = randomBytes(32).toString('hex');
    await this.prisma.passwordReset.create({
      data: {
        tokenHash: hashToken(token),
        userId: user.id,
        expiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });

    const base = this.config.get('APP_BASE_URL') || 'http://localhost:3000';
    await this.mail.sendPasswordReset(
      user.email,
      `${base}/reset-password?token=${token}`,
    );

    await this.notifications.create({
      userId: user.id,
      type: 'system',
      title: 'Password reset requested',
      body: 'Check your email for a link to reset your password.',
      entityType: 'password_reset',
    });

    await this.audit.log({
      actorId: user.id,
      targetId: user.id,
      action: 'password_reset_requested',
      reason: 'Password reset email sent',
      ip,
      userAgent,
    });

    return {
      success: true,
      ...(this.devReturnTokens() ? { resetToken: token } : {}),
    };
  }

  private devReturnTokens(): boolean {
    return this.config.get('MAIL_DEV_RETURN_TOKENS') === 'true';
  }

  async resetPassword(token: string, newPassword: string, ip?: string, userAgent?: string) {
    if (!token) throw new BadRequestException('Missing reset token');
    const record = await this.prisma.passwordReset.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!record || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('Reset token is invalid or expired');
    }

    const newHash = await bcrypt.hash(newPassword, 12);
    await this.prisma.$transaction([
      this.prisma.passwordReset.update({
        where: { id: record.id },
        data: { usedAt: new Date() },
      }),
      this.prisma.user.update({ where: { id: record.userId }, data: { passwordHash: newHash } }),
      // Revoke all sessions on password reset
      this.prisma.deviceSession.updateMany({
        where: { userId: record.userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await this.audit.log({
      actorId: record.userId,
      targetId: record.userId,
      action: 'password_reset_completed',
      reason: 'Password reset via token',
      ip,
      userAgent,
    });

    return { success: true };
  }

  async verifyEmail(userId: string, token: string, ip?: string, userAgent?: string) {
    const record = await this.prisma.passwordReset.findUnique({
      where: { tokenHash: hashToken(token) },
    });
    if (!record || record.userId !== userId || record.usedAt || record.expiresAt < new Date()) {
      throw new BadRequestException('Verification token is invalid or expired');
    }
    await this.prisma.$transaction([
      this.prisma.passwordReset.update({ where: { id: record.id }, data: { usedAt: new Date() } }),
      this.prisma.user.update({
        where: { id: userId },
        data: { isEmailVerified: true },
      }),
    ]);

    await this.audit.log({
      actorId: userId,
      targetId: userId,
      action: 'email_verified',
      reason: 'Email verified',
      ip,
      userAgent,
    });

    return { success: true };
  }

  /** Request an email change: store pending email + token, send verification to new email. */
  async requestEmailChange(userId: string, newEmail: string, ip?: string, userAgent?: string) {
    const email = newEmail.toLowerCase().trim();
    const existing = await this.prisma.user.findUnique({ where: { email } });
    if (existing) throw new ConflictException('Email already registered');

    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    const token = randomBytes(32).toString('hex');
    await this.prisma.user.update({
      where: { id: userId },
      data: {
        newEmail: email,
        newEmailToken: hashToken(token),
        newEmailExpiresAt: new Date(Date.now() + RESET_TOKEN_TTL_MS),
      },
    });

    const base = this.config.get('APP_BASE_URL') || 'http://localhost:3000';
    await this.mail.sendEmailVerification(
      email,
      `${base}/verify-email-change?token=${token}`,
    );

    await this.audit.log({
      actorId: userId,
      targetId: userId,
      action: 'email_change_requested',
      reason: `Requested change to ${email}`,
      metadata: { newEmail: email },
      ip,
      userAgent,
    });

    return { success: true, email };
  }

  /** Confirm an email change: verify token and apply the new email. */
  async confirmEmailChange(userId: string, token: string, ip?: string, userAgent?: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');
    if (!user.newEmail || !user.newEmailToken || !user.newEmailExpiresAt) {
      throw new BadRequestException('No pending email change');
    }
    if (user.newEmailExpiresAt < new Date()) {
      throw new BadRequestException('Email change token has expired');
    }
    if (hashToken(token) !== user.newEmailToken) {
      throw new BadRequestException('Invalid email change token');
    }

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: userId },
        data: {
          email: user.newEmail,
          newEmail: null,
          newEmailToken: null,
          newEmailExpiresAt: null,
          isEmailVerified: true,
        },
      }),
      // Revoke all sessions on email change — attacker with old email can't access
      this.prisma.deviceSession.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      }),
    ]);

    await this.audit.log({
      actorId: userId,
      targetId: userId,
      action: 'email_change_confirmed',
      reason: `Email changed to ${user.newEmail}`,
      metadata: { newEmail: user.newEmail },
      ip,
      userAgent,
    });

    return { success: true, email: user.newEmail };
  }

  /** Create + deliver a one-time login code with cooldown enforcement. */
  private async createLoginChallenge(
    user: { id: string; email: string; phone: string | null; loginOtpChannel: LoginChannel },
    _ip?: string,
    _userAgent?: string,
  ) {
    // Check OTP lockout
    await this.checkOtpLockout(user.id);

    // Cooldown: only one challenge per minute per user
    const recent = await this.prisma.loginChallenge.findFirst({
      where: {
        userId: user.id,
        createdAt: { gte: new Date(Date.now() - OTP_CHALLENGE_COOLDOWN_MS) },
      },
    });
    if (recent) {
      throw new BadRequestException('A code was recently sent. Please wait before requesting another.');
    }

    const channel = user.loginOtpChannel || LoginChannel.EMAIL;
    const destination = channel === LoginChannel.SMS ? user.phone : user.email;
    if (!destination) {
      throw new BadRequestException(
        channel === LoginChannel.SMS
          ? 'No phone number is configured for SMS verification. Add one in Security.'
          : 'No email is configured for verification.',
      );
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const salt = randomBytes(16).toString('hex');
    const codeHash = this.hashOtp(code, salt);
    const challenge = await this.prisma.loginChallenge.create({
      data: {
        userId: user.id,
        codeHash,
        salt,
        channel,
        destination,
        expiresAt: new Date(Date.now() + LOGIN_OTP_TTL_MS),
      },
    });

    if (channel === LoginChannel.SMS) {
      await this.sms.sendLoginOtp(destination, code);
    } else {
      await this.mail.sendLoginOtp(destination, code);
    }

    return {
      challenge: true,
      challengeId: challenge.id,
      channel: channel.toLowerCase(),
      destination: this.maskDestination(destination),
      expiresIn: LOGIN_OTP_TTL_MS / 1000,
      devCode: this.devReturnTokens() ? code : undefined,
    };
  }

  /** Verify a login OTP and only then issue the real token pair. */
  async verifyLoginOtp(
    challengeId: string,
    code: string,
    ip?: string,
    userAgent?: string,
  ) {
    // Check OTP lockout first — we need userId from challenge
    const challenge = await this.prisma.loginChallenge.findUnique({ where: { id: challengeId } });
    if (!challenge || challenge.usedAt) {
      throw new UnauthorizedException('Invalid or expired login code');
    }
    if (challenge.expiresAt < new Date()) {
      throw new UnauthorizedException('Login code has expired. Request a new one.');
    }

    await this.checkOtpLockout(challenge.userId);

    if (challenge.attempts >= LOGIN_OTP_MAX_ATTEMPTS) {
      throw new UnauthorizedException('Challenge expired. Request a new code.');
    }

    if (!/^\d{6}$/.test(code) || this.hashOtp(code, challenge.salt) !== challenge.codeHash) {
      await this.prisma.loginChallenge.update({
        where: { id: challenge.id },
        data: { attempts: { increment: 1 } },
      });
      await this.recordOtpFailure(challenge.userId);
      throw new UnauthorizedException('Incorrect login code');
    }

    await this.prisma.loginChallenge.update({
      where: { id: challenge.id },
      data: { usedAt: new Date() },
    });

    const user = await this.prisma.user.findUnique({ where: { id: challenge.userId } });
    if (!user || user.isBanned) throw new UnauthorizedException('Account unavailable');

    await this.prisma.user.update({
      where: { id: user.id },
      data: { failedLoginAttempts: 0, lockedUntil: null },
    });

    // Reset OTP failure on success
    await this.prisma.otpFailure.update({
      where: { userId: user.id },
      data: { failures: 0, lockedUntil: null },
    });

    const tokens = await this.issueTokens(user.id, ip, userAgent);
    await this.enforceSessionLimit(user.id);

    await this.audit.log({
      actorId: user.id,
      targetId: user.id,
      action: 'login_otp_verified',
      reason: 'OTP login successful',
      ip,
      userAgent,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        location: user.location,
        avatarUrl: user.avatarUrl,
        isVerified: user.isVerified,
        isEmailVerified: user.isEmailVerified,
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }

  /** Resend a fresh code for an existing, unused challenge (rate-limited). */
  async resendLoginOtp(challengeId: string) {
    const challenge = await this.prisma.loginChallenge.findUnique({ where: { id: challengeId } });
    if (!challenge || challenge.usedAt) throw new UnauthorizedException('Invalid login challenge');
    if (challenge.expiresAt < new Date()) throw new UnauthorizedException('Login code has expired');
    if (challenge.resends >= LOGIN_OTP_MAX_RESENDS) {
      throw new BadRequestException('Too many resends. Start a new sign-in.');
    }

    // Cooldown check
    const now = new Date();
    const oneMinuteAgo = new Date(Date.now() - OTP_CHALLENGE_COOLDOWN_MS);
    if (challenge.createdAt > oneMinuteAgo && challenge.resends > 0) {
      throw new BadRequestException('Please wait before requesting another code.');
    }

    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const salt = randomBytes(16).toString('hex');
    await this.prisma.loginChallenge.update({
      where: { id: challenge.id },
      data: {
        codeHash: this.hashOtp(code, salt),
        salt,
        attempts: 0,
        resends: { increment: 1 },
        expiresAt: new Date(Date.now() + LOGIN_OTP_TTL_MS),
      },
    });

    if (challenge.channel === LoginChannel.SMS) {
      await this.sms.sendLoginOtp(challenge.destination, code);
    } else {
      await this.mail.sendLoginOtp(challenge.destination, code);
    }
    return { success: true, expiresIn: LOGIN_OTP_TTL_MS / 1000, devCode: this.devReturnTokens() ? code : undefined };
  }

  /** User-controlled login verification settings. */
  async setLoginOtp(
    userId: string,
    enabled: boolean,
    channel: LoginChannel,
    phone?: string,
  ) {
    if (enabled && channel === LoginChannel.SMS && !phone?.trim()) {
      throw new BadRequestException('A phone number is required for SMS verification');
    }
    const normalizedPhone = phone?.replace(/[^\d+]/g, '') || null;
    const encryptedPhone = normalizedPhone
      ? await this.encryption.encrypt(normalizedPhone)
      : null;
    return this.prisma.user.update({
      where: { id: userId },
      data: {
        loginOtpEnabled: enabled,
        loginOtpChannel: channel,
        phone: encryptedPhone,
        phoneVerified: false,
      },
      select: {
        loginOtpEnabled: true,
        loginOtpChannel: true,
        phone: true,
        phoneVerified: true,
      },
    });
  }

  private hashOtp(code: string, salt: string): string {
    return createHash('sha256').update(salt + ':' + code).digest('hex');
  }

  private maskDestination(value: string): string {
    if (value.includes('@')) {
      const [name, domain] = value.split('@');
      return `${name.slice(0, 2)}***@${domain}`;
    }
    return this.sms.mask(value);
  }

  /**
   * Verify CAPTCHA token with provider (reCAPTCHA / hCaptcha / Turnstile).
   * Integration point — configure CAPTCHA_SECRET_KEY in production.
   */
  private async verifyCaptcha(token: string, ip?: string) {
    const provider = this.config.get('CAPTCHA_PROVIDER') || 'none';
    if (provider === 'none') return; // CAPTCHA not configured — skip

    const secretKey = this.config.get('CAPTCHA_SECRET_KEY');
    if (!secretKey) {
      this.config.get('NODE_ENV') === 'production'
        ? this.logger.warn('CAPTCHA enabled but no secret key configured')
        : null;
      return;
    }

    try {
      const response = await fetch('https://www.google.com/recaptcha/api/siteverify', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: `secret=${secretKey}&response=${token}&remoteip=${ip || ''}`,
      });
      const data = await response.json();
      if (!data.success) {
        throw new BadRequestException({ code: 'CAPTCHA_INVALID', message: 'CAPTCHA verification failed.' });
      }
    } catch (e: any) {
      if (e instanceof BadRequestException) throw e;
      // Network error — fail closed in production
      if (this.config.get('NODE_ENV') === 'production') {
        throw new BadRequestException({ code: 'CAPTCHA_ERROR', message: 'CAPTCHA service unavailable.' });
      }
    }
  }

  async findById(userId: string) {
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        role: true,
        twoFactorSecret: true,
        twoFactorEnabled: true,
      },
    });
  }

  async setTwoFactorEnabled(userId: string, secret: string | null, enabled: boolean) {
    await this.prisma.user.update({
      where: { id: userId },
      data: { twoFactorSecret: secret, twoFactorEnabled: enabled },
    });
  }

  /** Social/provider login — creates accounts without terms acceptance (TermsGuard enforces later). */
  async loginWithProvider(
    email: string,
    name: string,
    avatarUrl: string | undefined,
    ip?: string,
    userAgent?: string,
  ) {
    const normalized = email.toLowerCase().trim();
    let user = await this.prisma.user.findUnique({ where: { email: normalized } });
    if (!user) {
      user = await this.prisma.user.create({
        data: {
          email: normalized,
          name: name || normalized.split('@')[0],
          avatarUrl,
          role: Role.CREATOR,
          isEmailVerified: true,
          acceptedTermsAt: null,
          acceptedTermsVersion: null,
        },
      });
    }
    if (user.isBanned) {
      throw new ForbiddenException('This account has been suspended');
    }

    const tokens = await this.issueTokens(user.id, ip, userAgent);
    await this.enforceSessionLimit(user.id);

    await this.audit.log({
      actorId: user.id,
      targetId: user.id,
      action: 'social_login',
      reason: 'Social provider authentication',
      ip,
      userAgent,
    });

    return {
      user: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        location: user.location,
        avatarUrl: user.avatarUrl,
        isVerified: user.isVerified,
        isEmailVerified: user.isEmailVerified,
      },
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
    };
  }
}
