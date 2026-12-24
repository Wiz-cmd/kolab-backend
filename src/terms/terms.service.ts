import { Injectable, BadRequestException, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Terms of Service / Privacy Policy acceptance tracking.
 * Required at signup; re-required when the version changes.
 */
@Injectable()
export class TermsService {
  // Bump this when you materially change ToS / Privacy Policy.
  // All users must re-accept; existing acceptances become stale.
  readonly CURRENT_VERSION = '2027-01';

  get currentVersion(): string {
    return this.CURRENT_VERSION;
  }

  constructor(private prisma: PrismaService) {}

  /** Returns the current terms version and whether the user has accepted it. */
  async status(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { acceptedTermsAt: true, acceptedTermsVersion: true },
    });
    if (!user) throw new NotFoundException('User not found');

    const accepted =
      !!user.acceptedTermsAt &&
      user.acceptedTermsVersion === this.CURRENT_VERSION;

    return {
      version: this.CURRENT_VERSION,
      accepted,
      acceptedAt: user.acceptedTermsAt,
    };
  }

  /** Record acceptance of the current terms version. */
  async accept(userId: string) {
    const user = await this.prisma.user.update({
      where: { id: userId },
      data: {
        acceptedTermsAt: new Date(),
        acceptedTermsVersion: this.CURRENT_VERSION,
      },
      select: { id: true, acceptedTermsAt: true, acceptedTermsVersion: true },
    });
    return user;
  }

  /** Middleware-friendly check: throws if user hasn't accepted current terms. */
  async requireAccepted(userId: string) {
    const { accepted } = await this.status(userId);
    if (!accepted) {
      throw new BadRequestException({
        code: 'TERMS_NOT_ACCEPTED',
        message: 'You must accept the Terms of Service and Privacy Policy before using this feature.',
        version: this.CURRENT_VERSION,
      });
    }
  }
}
