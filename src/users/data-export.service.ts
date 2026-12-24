import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { EncryptionService } from '../common/encryption.service';

/**
 * Data export service for POPIA / GDPR right to access.
 *
 * Provides users with a complete, machine-readable dump of all personal data
 * Kolab holds about them. Required by POPIA Section 5 and GDPR Article 15.
 *
 * Export includes:
 *   - Profile data (encrypted fields are decrypted for the owner)
 *   - Posts, comments, likes, engagements
 *   - Deals (as brand or creator)
 *   - Portfolio items and collections
 *   - Messages (content is E2EE — only metadata is exportable server-side)
 *   - Notifications
 *   - Reports made/received
 *   - Withdrawals
 *   - Verification status
 *   - Login attempts (audit)
 *   - Device sessions
 */
@Injectable()
export class DataExportService {
  constructor(
    private prisma: PrismaService,
    private encryption: EncryptionService,
  ) {}

  async exportUserData(userId: string) {
    const user = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!user) throw new NotFoundException('User not found');

    // Decrypt phone for the owner
    const phone = await this.encryption.decryptOrPassthrough(user.phone);

    const profile = {
      id: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
      location: user.location,
      phone,
      avatarUrl: user.avatarUrl,
      coverUrl: user.coverUrl,
      rate: user.rate,
      bio: user.bio,
      measurements: user.measurements,
      isVerified: user.isVerified,
      isEmailVerified: user.isEmailVerified,
      verificationStatus: user.verificationStatus,
      dateOfBirth: user.dateOfBirth,
      ageVerified: user.ageVerified,
      acceptedTermsAt: user.acceptedTermsAt,
      acceptedTermsVersion: user.acceptedTermsVersion,
      availableForCollab: user.availableForCollab,
      availableUntil: user.availableUntil,
      showProfileViews: user.showProfileViews,
      followersCount: user.followersCount,
      collabsCount: user.collabsCount,
      balance: user.balance,
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
    };

    const [
      posts,
      comments,
      likes,
      engagements,
      dealsSent,
      dealsReceived,
      portfolioItems,
      portfolioCollections,
      messages,
      notifications,
      reportsMade,
      reportsReceived,
      withdrawals,
      verifications,
      loginAttempts,
      deviceSessions,
      follows,
      followers,
    ] = await Promise.all([
      this.prisma.post.findMany({ where: { authorId: userId } }),
      this.prisma.comment.findMany({ where: { authorId: userId } }),
      this.prisma.like.findMany({ where: { userId } }),
      this.prisma.engagement.findMany({ where: { userId } }),
      this.prisma.deal.findMany({ where: { brandId: userId } }),
      this.prisma.deal.findMany({ where: { creatorId: userId } }),
      this.prisma.portfolioItem.findMany({ where: { userId } }),
      this.prisma.portfolioCollection.findMany({ where: { userId } }),
      this.prisma.message.findMany({ where: { senderId: userId } }),
      this.prisma.notification.findMany({ where: { userId } }),
      this.prisma.report.findMany({ where: { reporterId: userId } }),
      this.prisma.report.findMany({ where: { reportedUserId: userId } }),
      this.prisma.withdrawal.findMany({ where: { userId } }),
      this.prisma.verification.findMany({ where: { userId } }),
      this.prisma.loginAttempt.findMany({
        where: { userId },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
      this.prisma.deviceSession.findMany({
        where: { userId, revokedAt: null },
        select: {
          id: true,
          deviceFingerprint: true,
          ip: true,
          userAgent: true,
          lastUsedAt: true,
          expiresAt: true,
          createdAt: true,
        },
      }),
      this.prisma.follow.findMany({
        where: { followerId: userId },
        select: { followingId: true, createdAt: true },
      }),
      this.prisma.follow.findMany({
        where: { followingId: userId },
        select: { followerId: true, createdAt: true },
      }),
    ]);

    return {
      exportedAt: new Date().toISOString(),
      profile,
      posts,
      comments,
      likes,
      engagements,
      deals: { asBrand: dealsSent, asCreator: dealsReceived },
      portfolio: { items: portfolioItems, collections: portfolioCollections },
      messages: {
        // E2EE note: message content is encrypted client-side; server only stores ciphertext
        count: messages.length,
        metadata: messages.map((m) => ({
          id: m.id,
          dealId: m.dealId,
          isRead: m.isRead,
          createdAt: m.createdAt,
        })),
      },
      notifications,
      reports: { made: reportsMade, received: reportsReceived },
      withdrawals,
      verifications,
      loginAttempts,
      deviceSessions,
      social: { following: follows, followers: followers },
    };
  }
}
