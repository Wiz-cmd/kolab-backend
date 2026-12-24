import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';
import { ConfigService } from '@nestjs/config';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';

@ApiTags('captcha')
@Controller('captcha')
export class CaptchaController {
  constructor(private config: ConfigService) {}

  @ApiOperation({ summary: 'Get CAPTCHA configuration for the client' })
  @Get('config')
  @UseGuards(JwtAuthGuard)
  config() {
    const provider = this.config.get('CAPTCHA_PROVIDER') || 'none';
    const enabled = this.config.get('CAPTCHA_ENABLED') === 'true' || provider !== 'none';
    const siteKey =
      provider === 'recaptcha'
        ? this.config.get('CAPTCHA_SITE_KEY')
        : provider === 'hcaptcha'
          ? this.config.get('CAPTCHA_SITE_KEY')
          : provider === 'turnstile'
            ? this.config.get('CAPTCHA_SITE_KEY')
            : '';

    return {
      enabled,
      provider: enabled ? provider : 'none',
      siteKey,
      // After N failed password attempts, require CAPTCHA
      threshold: 3,
    };
  }
}
