import { Injectable, NestMiddleware, Logger, OnModuleInit } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';
import { ConfigService } from '@nestjs/config';
import { RedisService } from './redis.service';

/**
 * Distributed rate limiter for Kolab.
 *
 * Keys requests by BOTH IP and account identifier (email/challengeId from body).
 * Uses Redis for multi-instance deployments with in-memory fallback.
 *
 * Limits:
 *   - Auth endpoints: 5 attempts per account per minute (prevents IP rotation bypass)
 *   - Auth endpoints: 30 attempts per IP per minute (general IP throttle)
 *   - Upload endpoints: 100 per IP per minute
 *   - General API: 100 per IP per minute
 *
 * Redis keys use fixed windows: ratelimit:{scope}:{key}:{window}
 */
@Injectable()
export class RateLimitMiddleware implements NestMiddleware, OnModuleInit {
  private readonly logger = new Logger(RateLimitMiddleware.name);

  // In-memory buckets (fallback when Redis is unavailable)
  private buckets = new Map<string, { count: number; resetAt: number }>();

  // Redis client
  private redis: RedisService | null = null;

  // Scope definitions: [scopeName, maxAttempts, windowMs]
  private readonly scopes = {
    authAccount: { max: 5, windowMs: 60_000 },   // per account (email/challengeId)
    authIp:      { max: 30, windowMs: 60_000 },   // per IP on /api/auth/*
    uploadIp:    { max: 100, windowMs: 60_000 },  // per IP on /api/uploads/*
    generalIp:   { max: 100, windowMs: 60_000 },  // per IP on everything else
  } as const;

  constructor(
    private config: ConfigService,
    private redisService: RedisService,
  ) {}

  async onModuleInit() {
    this.redis = this.redisService.isAvailable() ? this.redisService : null;
    if (!this.redis) {
      this.logger.warn(
        'Redis unavailable — rate limiting degraded to in-memory (single instance only).',
      );
    }
  }

  use(req: Request, res: Response, next: NextFunction) {
    const path = req.originalUrl || req.url;

    // Determine scope based on path
    let scope: keyof typeof this.scopes;
    if (path.startsWith('/api/uploads/')) {
      scope = 'uploadIp';
    } else if (path.startsWith('/api/auth/')) {
      scope = 'authIp'; // IP limit always applies to auth
    } else {
      scope = 'generalIp';
    }

    const { max, windowMs } = this.scopes[scope];
    const ip = req.ip || (req.connection && (req.connection as any).remoteAddress) || 'unknown';
    const ipKey = `ip:${scope}:${ip}`;

    // Check IP-based limit
    this.checkAndIncrement(ipKey, max, windowMs, (limited, remaining, resetAt) => {
      if (limited) {
        res.setHeader('Retry-After', String(Math.ceil((resetAt - Date.now()) / 1000)));
        res.setHeader('X-RateLimit-Limit', String(max));
        res.setHeader('X-RateLimit-Remaining', String(remaining));
        res.status(429).json({
          statusCode: 429,
          message: 'Too many requests from this IP. Please slow down.',
          error: 'TooManyRequests',
          requestId: (req as any).requestId,
          path,
          timestamp: new Date().toISOString(),
        });
        return;
      }
      res.setHeader('X-RateLimit-Limit', String(max));
      res.setHeader('X-RateLimit-Remaining', String(remaining));

      // For auth endpoints, also enforce per-account limit
      if (scope === 'authIp') {
        const accountId = this.extractAccountIdentifier(req);
        if (accountId) {
          const acctKey = `account:authAccount:${accountId}`;
          const acctMax = this.scopes.authAccount.max;
          const acctWindow = this.scopes.authAccount.windowMs;
          this.checkAndIncrement(acctKey, acctMax, acctWindow, (acctLimited, acctRemaining, acctReset) => {
            if (acctLimited) {
              res.setHeader('Retry-After', String(Math.ceil((acctReset - Date.now()) / 1000)));
              res.setHeader('X-RateLimit-Limit-Account', String(acctMax));
              res.setHeader('X-RateLimit-Remaining-Account', String(acctRemaining));
              res.status(429).json({
                statusCode: 429,
                message: 'Too many login attempts for this account. Please try again later.',
                error: 'TooManyRequests',
                requestId: (req as any).requestId,
                path,
                timestamp: new Date().toISOString(),
              });
              return;
            }
            res.setHeader('X-RateLimit-Limit-Account', String(acctMax));
            res.setHeader('X-RateLimit-Remaining-Account', String(acctRemaining));
            next();
          });
          return;
        }
      }

      next();
    });
  }

  /**
   * Extract the account identifier from the request body for per-account limiting.
   * For login: email. For OTP verify: challengeId. For register: email.
   */
  private extractAccountIdentifier(req: Request): string | null {
    const body = req.body as any;
    if (!body) return null;

    // Login / register: use email (normalized)
    if (body.email) return `email:${body.email.toLowerCase().trim()}`;

    // OTP verify: use challengeId
    if (body.challengeId) return `challenge:${body.challengeId}`;

    // Password reset: use email
    if (body.email) return `email:${body.email.toLowerCase().trim()}`;

    return null;
  }

  /**
   * Check and increment a rate limit bucket. Supports Redis (distributed) or in-memory.
   * Callback receives (limited, remaining, resetAt).
   */
  private checkAndIncrement(
    key: string,
    max: number,
    windowMs: number,
    cb: (limited: boolean, remaining: number, resetAt: number) => void,
  ) {
    if (this.redis) {
      this.checkRedis(key, max, windowMs, cb);
    } else {
      this.checkMemory(key, max, windowMs, cb);
    }
  }

  private checkMemory(
    key: string,
    max: number,
    windowMs: number,
    cb: (limited: boolean, remaining: number, resetAt: number) => void,
  ) {
    const now = Date.now();
    let bucket = this.buckets.get(key);

    if (!bucket || now >= bucket.resetAt) {
      bucket = { count: 0, resetAt: now + windowMs };
      this.buckets.set(key, bucket);
    }

    bucket.count += 1;
    const remaining = Math.max(0, max - bucket.count);

    if (bucket.count > max) {
      cb(true, 0, bucket.resetAt);
    } else {
      cb(false, remaining, bucket.resetAt);
    }

    // Bounded cleanup
    if (this.buckets.size > 10_000) {
      for (const [k, b] of this.buckets) {
        if (now >= b.resetAt) this.buckets.delete(k);
      }
    }
  }

  private async checkRedis(
    key: string,
    max: number,
    windowMs: number,
    cb: (limited: boolean, remaining: number, resetAt: number) => void,
  ) {
    try {
      const now = Date.now();
      const windowKey = `ratelimit:${key}:${Math.floor(now / windowMs)}`;
      const resetAt = (Math.floor(now / windowMs) + 1) * windowMs;

      const redis = this.redis;
      if (!redis) {
        this.checkMemory(key, max, windowMs, cb);
        return;
      }
      const client = redis.client;
      const current = await client.incr(windowKey);
      if (current === 1) {
        await client.expire(windowKey, Math.ceil(windowMs / 1000));
      }

      const remaining = Math.max(0, max - current);

      if (current > max) {
        cb(true, 0, resetAt);
      } else {
        cb(false, remaining, resetAt);
      }
    } catch (e: any) {
      // Redis failure — fall back to in-memory
      this.logger.warn(`Redis error: ${e.message} — falling back to in-memory`);
      this.checkMemory(key, max, windowMs, cb);
    }
  }
}
