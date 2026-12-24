import { Injectable, Logger, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient, RedisClientType } from 'redis';

/**
 * Redis service for distributed rate limiting, caching, and session storage.
 * Required for multi-instance deployments.
 */
@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RedisService.name);
  private client: RedisClientType | null = null;

  constructor(private config: ConfigService) {}

  async onModuleInit() {
    const url = this.config.get('REDIS_URL');
    if (!url) {
      this.logger.warn(
        'REDIS_URL not set — rate limiting and caching will be degraded to single-instance mode.',
      );
      return;
    }
    this.client = createClient({ url });
    this.client.on('error', (e) => this.logger.error(`Redis error: ${e.message}`));
    await this.client.connect();
    this.logger.log('Redis connected');
  }

  async onModuleDestroy() {
    await this.client?.quit();
  }

  get client(): RedisClientType {
    if (!this.client) throw new Error('Redis not initialized');
    return this.client;
  }

  isAvailable(): boolean {
    return this.client !== null && this.client.isOpen;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const keyWithPrefix = `kolab:${key}`;
    const multi = this.client.multi();
    multi.incr(keyWithPrefix);
    multi.expire(keyWithPrefix, ttlSeconds);
    const results = await multi.exec();
    return (results?.[0] as number) || 0;
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(`kolab:${key}`);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (ttlSeconds) {
      await this.client.setEx(`kolab:${key}`, ttlSeconds, value);
    } else {
      await this.client.set(`kolab:${key}`, value);
    }
  }

  async del(key: string): Promise<void> {
    await this.client.del(`kolab:${key}`);
  }

  async delPattern(pattern: string): Promise<void> {
    const keys = await this.client.keys(`kolab:${pattern}*`);
    if (keys.length > 0) {
      await this.client.del(keys);
    }
  }
}
