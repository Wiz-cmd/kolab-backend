import { Injectable, Logger, BadRequestException } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'crypto';

/**
 * Webhook security utilities for verifying incoming provider callbacks.
 *
 * Supports HMAC-SHA256 and HMAC-MD5 signature verification with constant-time
 * comparison to prevent timing attacks.
 *
 * Usage:
 *   const valid = this.webhookSecurity.verifyHmac(
 *     payload,          // raw request body (string or Buffer)
 *     signature,        // signature header from provider
 *     secret,           // provider secret key
 *     { algorithm: 'sha256', headerName: 'x-signature' }
 *   );
 */
@Injectable()
export class WebhookSecurityService {
  private readonly logger = new Logger(WebhookSecurityService.name);

  /**
   * Verify an HMAC signature with constant-time comparison.
   *
   * @param payload - Raw request body as received from the provider
   * @param signature - Signature header value
   * @param secret - Provider shared secret
   * @param options - algorithm (sha256 | md5 | sha1), encoding (hex | base64)
   * @returns true if signature is valid
   * @throws BadRequestException if signature is missing or invalid
   */
  verifyHmac(
    payload: string | Buffer,
    signature: string | undefined,
    secret: string,
    options: {
      algorithm?: 'sha256' | 'md5' | 'sha1';
      encoding?: 'hex' | 'base64';
    } = {},
  ): boolean {
    const algorithm = options.algorithm || 'sha256';
    const encoding = options.encoding || 'hex';

    if (!signature) {
      this.logger.warn('Webhook signature missing');
      throw new BadRequestException('Missing webhook signature');
    }

    if (!secret) {
      this.logger.error('Webhook secret not configured');
      throw new BadRequestException('Webhook verification misconfigured');
    }

    const buffer = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
    const expected = createHmac(algorithm, secret).update(buffer).digest(encoding);

    // Constant-time comparison to prevent timing attacks
    const sigBuffer = Buffer.from(signature, encoding);
    const expectedBuffer = Buffer.from(expected, encoding);

    if (sigBuffer.length !== expectedBuffer.length) {
      this.logger.warn('Webhook signature length mismatch');
      return false;
    }

    const valid = timingSafeEqual(sigBuffer, expectedBuffer);
    if (!valid) {
      this.logger.warn('Webhook signature verification failed');
    }

    return valid;
  }

  /**
   * Verify a PayFast ITN (Instant Transaction Notification) MD5 signature.
   * PayFast concatenates specific fields in a fixed order.
   */
  verifyPayFast(
    fields: Record<string, string>,
    signature: string | undefined,
    passphrase: string,
  ): boolean {
    if (!signature) {
      throw new BadRequestException('Missing PayFast signature');
    }

    // PayFast signature excludes the signature field itself
    const excluded = ['signature', 'sig'];
    const sortedKeys = Object.keys(fields)
      .filter((k) => !excluded.includes(k.toLowerCase()))
      .sort();

    // PayFast uses URL-encoded key=value pairs joined by &
    const parts = sortedKeys.map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(fields[k])}`);
    const dataString = parts.join('&');

    // Append passphrase if configured
    const dataWithPassphrase = passphrase ? `${dataString}&passphrase=${passphrase}` : dataString;

    const expected = createHmac('md5', passphrase).update(dataWithPassphrase).digest('hex');

    const sigBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');

    if (sigBuffer.length !== expectedBuffer.length) return false;
    return timingSafeEqual(sigBuffer, expectedBuffer);
  }

  /**
   * Verify an Ozow notification MD5 signature.
   * Ozow concatenates: MerchantCode + SiteCode + CountryCode + CurrencyCode + Amount +
   * TransactionReference + BankReference + CancelUrl + ErrorUrl + SuccessUrl + NotifyUrl + PrivateKey
   */
  verifyOzow(
    fields: {
      MerchantCode: string;
      SiteCode: string;
      CountryCode: string;
      CurrencyCode: string;
      Amount: string;
      TransactionReference: string;
      BankReference?: string;
      CancelUrl: string;
      ErrorUrl: string;
      SuccessUrl: string;
      NotifyUrl: string;
    },
    signature: string | undefined,
    privateKey: string,
  ): boolean {
    if (!signature) {
      throw new BadRequestException('Missing Ozow signature');
    }

    const dataString =
      fields.MerchantCode +
      fields.SiteCode +
      fields.CountryCode +
      fields.CurrencyCode +
      fields.Amount +
      fields.TransactionReference +
      (fields.BankReference || '') +
      fields.CancelUrl +
      fields.ErrorUrl +
      fields.SuccessUrl +
      fields.NotifyUrl +
      privateKey;

    const expected = createHmac('md5', privateKey).update(dataString).digest('hex');

    const sigBuffer = Buffer.from(signature, 'hex');
    const expectedBuffer = Buffer.from(expected, 'hex');

    if (sigBuffer.length !== expectedBuffer.length) return false;
    return timingSafeEqual(sigBuffer, expectedBuffer);
  }
}
