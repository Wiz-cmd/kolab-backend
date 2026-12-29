import { Controller, Get, Res, Inject, OnModuleInit } from '@nestjs/common';
import type { Response } from 'express';
import { PrismaService } from './prisma/prisma.service';
import { ConfigService } from '@nestjs/config';
import { EncryptionService } from './common/encryption.service';
import { RedisService } from './common/redis.service';

@Controller()
export class AppController implements OnModuleInit {
  private startupErrors: string[] = [];

  constructor(
    private config: ConfigService,
    private prisma: PrismaService,
    private encryption: EncryptionService,
    private redis: RedisService,
  ) {}

  onModuleInit() {
    // Validate required environment variables on startup
    const required = [
      'DATABASE_URL',
      'JWT_SECRET',
      'ENCRYPTION_MASTER_KEY',
      'APP_BASE_URL',
      'CORS_ORIGINS',
    ];
    for (const key of required) {
      if (!this.config.get(key)) {
        this.startupErrors.push(`Missing required env var: ${key}`);
      }
    }

    // Validate CORS is not wildcard in production
    if (this.config.get('NODE_ENV') === 'production') {
      const cors = this.config.get('CORS_ORIGINS');
      if (cors === '*') {
        this.startupErrors.push('CORS_ORIGINS cannot be "*" in production');
      }
      if (this.config.get('SWAGGER_ENABLED') === 'true') {
        this.startupErrors.push('SWAGGER_ENABLED must be false in production');
      }
      if (!this.config.get('ENCRYPTION_MASTER_KEY')) {
        this.startupErrors.push('ENCRYPTION_MASTER_KEY is required in production');
      }
    }

    if (this.startupErrors.length > 0) {
      console.error('FATAL: Startup validation failed:');
      this.startupErrors.forEach((e) => console.error(`  - ${e}`));
      // In production, exit so the orchestrator can restart
      if (this.config.get('NODE_ENV') === 'production') {
        process.exit(1);
      }
    }
  }

  @Get()
  root() {
    return {
      name: 'Kolab API',
      version: '1.2.0',
      status: 'ok',
      prefix: '/api',
    };
  }

  /**
   * Liveness probe: the process is up. Deliberately does NOT touch the DB so
   * an orchestrator can distinguish "app crashed" from "database unavailable".
   */
  @Get('health/live')
  live() {
    return { status: 'ok', uptime: process.uptime(), timestamp: new Date().toISOString() };
  }

  /**
   * Readiness probe used by Render. Returns 503 when the database is
   * unreachable so the platform does not mark a broken instance as healthy.
   */
  @Get('health/ready')
  async ready(@Res({ passthrough: true }) res: Response) {
    return this.health(res);
  }

  @Get('health')
  async health(@Res({ passthrough: true }) res: Response) {
    let db = 'down';
    try {
      await this.prisma.$queryRawUnsafe('SELECT 1');
      db = 'up';
    } catch {
      db = 'down';
    }

    const encryptionReady = this.encryption.isReady();
    const redisReady = this.redis.isAvailable();

    const healthy = db === 'up' && encryptionReady;
    res.status(healthy ? 200 : 503);
    return {
      status: healthy ? 'ok' : 'degraded',
      db,
      encryption: encryptionReady ? 'ok' : 'unavailable',
      redis: redisReady ? 'ok' : 'unavailable',
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    };
  }
}
