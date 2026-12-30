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
  private _client: RedisClientType | null = null;

  constructor(private config: ConfigService) {}

  async onModuleInit() {
    const url = this.config.get('REDIS_URL');
    if (!url) {
      this.logger.warn(
        'REDIS_URL not set — rate limiting and caching will be degraded to single-instance mode.',
      );
      return;
    }
    this._client = createClient({ url });
    this._client.on('error', (e) => this.logger.error(`Redis error: ${e.message}`));
    await this._client.connect();
    this.logger.log('Redis connected');
  }

  async onModuleDestroy() {
    await this._client?.quit();
  }

  /** Raw client for advanced operations (e.g. rate limiter). Throws if unavailable. */
  get client(): RedisClientType {
    if (!this._client) throw new Error('Redis not initialized');
    return this._client;
  }

  isAvailable(): boolean {
    return this._client !== null && this._client.isOpen;
  }

  async incr(key: string, ttlSeconds: number): Promise<number> {
    const c = this.client;
    const keyWithPrefix = `kolab:${key}`;
    const multi = c.multi();
    multi.incr(keyWithPrefix);
    multi.expire(keyWithPrefix, ttlSeconds);
    const results = await multi.exec();
    return (results?.[0] as number) || 0;
  }

  async get(key: string): Promise<string | null> {
    return this.client.get(`kolab:${key}`);
  }

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    const c = this.client;
    if (ttlSeconds) {
      await c.setEx(`kolab:${key}`, ttlSeconds, value);
    } else {
      await c.set(`kolab:${key}`, value);
    }
  }

  async del(key: string): Promise<void> {
    await this.client.del(`kolab:${key}`);
  }

  async delPattern(pattern: string): Promise<void> {
    const c = this.client;
    const keys = await c.keys(`kolab:${pattern}*`);
    if (keys.length > 0) {
      await c.del(keys);
    }
  }
}
