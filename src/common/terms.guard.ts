import {
  Injectable,
  CanActivate,
  ExecutionContext,
  BadRequestException,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { TermsService } from '../terms/terms.service';
import { CurrentUser } from './current-user.decorator';

/**
 * Route guard that blocks access unless the user has accepted the current
 * Terms of Service / Privacy Policy version.
 *
 * Usage:
 *   @UseGuards(JwtAuthGuard, TermsGuard)
 *   @Post('deals') createDeal(...)
 *
 * Public routes (auth, terms status/accept) should NOT use this guard.
 */
@Injectable()
export class TermsGuard implements CanActivate {
  constructor(
    private reflector: Reflector,
    private terms: TermsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest();
    const userId = req.user?.id || req.user?.sub;

    if (!userId) {
      // No authenticated user — let other guards (e.g. JwtAuthGuard) handle it.
      return true;
    }

    const { accepted } = await this.terms.status(userId);
    if (!accepted) {
      throw new BadRequestException({
        code: 'TERMS_NOT_ACCEPTED',
        message:
          'You must accept the Terms of Service and Privacy Policy before using this feature.',
        version: this.terms.currentVersion,
        acceptUrl: '/api/terms/accept',
      });
    }

    return true;
  }
}
