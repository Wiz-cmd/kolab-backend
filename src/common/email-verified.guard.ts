import {
  Injectable,
  CanActivate,
  ExecutionContext,
  BadRequestException,
} from '@nestjs/common';

/**
 * Route guard that blocks access unless the user has verified their email.
 *
 * Usage:
 *   @UseGuards(JwtAuthGuard, EmailVerifiedGuard)
 *   @Post('deals') createDeal(...)
 */
@Injectable()
export class EmailVerifiedGuard implements CanActivate {
  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const user = req.user as { id?: string; isEmailVerified?: boolean } | undefined;

    if (!user) {
      // No authenticated user — let other guards (e.g. JwtAuthGuard) handle it.
      return true;
    }

    if (!user.isEmailVerified) {
      throw new BadRequestException({
        code: 'EMAIL_NOT_VERIFIED',
        message:
          'You must verify your email address before using this feature. Check your inbox for a verification link.',
        verifyUrl: '/api/auth/verify-email',
      });
    }

    return true;
  }
}
