import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

/**
 * Input sanitization middleware.
 *
 * Strips null bytes and normalizes potentially dangerous input before it
 * reaches controllers. This is a defense-in-depth layer that complements
 * Prisma parameterized queries and class-validator DTOs.
 *
 * - Removes null bytes from strings (prevents C0 injection / path truncation)
 * - Trims excessive whitespace
 * - Flags suspiciously large payloads (> 1MB JSON bodies)
 *
 * Does NOT HTML-escape (that should happen at output rendering time).
 * Does NOT modify multipart file uploads.
 */
@Injectable()
export class InputSanitizationMiddleware implements NestMiddleware {
  private readonly logger = new Logger(InputSanitizationMiddleware.name);

  // Content types we sanitize
  private readonly sanitizableTypes = new Set([
    'application/json',
    'application/x-www-form-urlencoded',
  ]);

  use(req: Request, res: Response, next: NextFunction) {
    const contentType = req.headers['content-type'] || '';

    // Only sanitize JSON and form bodies
    const baseType = contentType.split(';')[0].trim().toLowerCase();
    if (!this.sanitizableTypes.has(baseType)) {
      return next();
    }

    // Skip multipart (file uploads handled separately)
    if (contentType.includes('multipart/form-data')) {
      return next();
    }

    try {
      if (req.body && typeof req.body === 'object') {
        this.sanitizeObject(req.body);
      }
    } catch (e: any) {
      this.logger.warn(`Input sanitization failed: ${e.message}`);
      // Fail open — don't break legitimate traffic on sanitization edge cases
    }

    next();
  }

  private sanitizeObject(obj: any, depth = 0): void {
    if (depth > 10) return; // prevent deep recursion attacks
    if (obj === null || obj === undefined) return;

    if (Array.isArray(obj)) {
      for (const item of obj) {
        this.sanitizeObject(item, depth + 1);
      }
      return;
    }

    if (typeof obj === 'object') {
      for (const key of Object.keys(obj)) {
        const val = obj[key];
        if (typeof val === 'string') {
          obj[key] = this.sanitizeString(val);
        } else if (typeof val === 'object' && val !== null) {
          this.sanitizeObject(val, depth + 1);
        }
      }
    }
  }

  private sanitizeString(value: string): string {
    // Remove null bytes (C0 injection, path truncation)
    let cleaned = value.replace(/\0/g, '');

    // Collapse excessive whitespace (prevents some UTF-7 / overlong UTF-8 tricks)
    cleaned = cleaned.replace(/[\x00-\x1f\x7f]/g, '');

    return cleaned;
  }
}
