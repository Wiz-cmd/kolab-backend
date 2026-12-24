import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as otplib from 'otplib';
import * as bcrypt from 'bcryptjs';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Optional TOTP-based 2FA for brands/admins.
 *
 * Uses `otplib`. Setup:
 *   1. enable() returns a secret + otpauth URL + recovery codes (store secret + hashed codes on user).
 *   2. User verifies a code -> twoFactorEnabled = true.
 *   3. On login, a user with 2FA must present a TOTP code or an unused recovery code.
 *   4. disable() clears the secret + recovery codes after verifying a code.
 *
 * Recovery codes: 8 codes, each 8 alphanumeric chars, bcrypt-hashed before storage.
 * Each code can be used once. After use, it is marked usedAt and cannot be reused.
 */
@Injectable()
export class TwoFactorService {
  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
  ) {}

  /** Generate a TOTP secret + 8 one-time recovery codes. */
  enable(issuer = this.config.get('APP_NAME') || 'Kolab', account?: string) {
    const secret = otplib.authenticator.generateSecret();
    const otpauth = otplib.authenticator.keyuri(account || 'user', issuer, secret);
    const recoveryCodes = Array.from({ length: 8 }, () =>
      Array.from({ length: 8 }, () =>
        'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[
          Math.floor(Math.random() * 36)
        ],
      ).join(''),
    );
    return { secret, otpauth, recoveryCodes };
  }

  /** Hash recovery codes with bcrypt and store them on the user. */
  async storeRecoveryCodes(userId: string, recoveryCodes: string[]) {
    const hashed = await Promise.all(
      recoveryCodes.map((code) => bcrypt.hash(code, 10)),
    );
    // Delete any existing unused recovery codes for this user.
    await this.prisma.recoveryCode.deleteMany({
      where: { userId, usedAt: null },
    });
    await this.prisma.recoveryCode.createMany({
      data: hashed.map((hash) => ({ userId, codeHash: hash })),
    });
  }

  /** Clear all unused recovery codes for a user (e.g. on 2FA disable). */
  async clearRecoveryCodes(userId: string) {
    await this.prisma.recoveryCode.deleteMany({
      where: { userId, usedAt: null },
    });
  }

  /**
   * Verify a TOTP code or a one-time recovery code.
   * Returns { valid: true, type } or { valid: false }.
   */
  async verify(
    userId: string,
    secret: string | null,
    token: string,
  ): Promise<{ valid: true; type: 'totp' | 'recovery' } | { valid: false }> {
    // Try TOTP first.
    if (secret) {
      try {
        if (otplib.authenticator.verify({ token, secret })) {
          return { valid: true, type: 'totp' };
        }
      } catch {
        // Fall through to recovery code check.
      }
    }

    // Try recovery codes (one-time use).
    const codes = await this.prisma.recoveryCode.findMany({
      where: { userId, usedAt: null },
    });
    for (const code of codes) {
      const match = await bcrypt.compare(token, code.codeHash);
      if (match) {
        // Mark as used.
        await this.prisma.recoveryCode.update({
          where: { id: code.id },
          data: { usedAt: new Date() },
        });
        return { valid: true, type: 'recovery' };
      }
    }

    return { valid: false };
  }

  /** Sync TOTP-only verification (no DB). Used when user object is in memory. */
  verifySync(secret: string, token: string): boolean {
    if (!token || !secret) return false;
    try {
      return otplib.authenticator.verify({ token, secret });
    } catch {
      return false;
    }
  }

  requireToken(token: string) {
    if (!token) throw new BadRequestException('2FA code is required');
    return token;
  }
}
