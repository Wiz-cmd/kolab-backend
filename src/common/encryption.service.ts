import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes, scrypt } from 'crypto';
import { promisify } from 'util';

const scryptAsync = promisify(scrypt);

/**
 * Field-level encryption for sensitive data at rest (phone, balance, rate, etc.).
 *
 * Uses AES-256-GCM with a key derived from `ENCRYPTION_MASTER_KEY` via scrypt.
 * Each value gets a random 16-byte IV; the IV is prepended to the ciphertext.
 * Output is base64-encoded for safe storage in a VARCHAR/TEXT column.
 *
 * Set `ENCRYPTION_MASTER_KEY` to a 32+ character random string.
 *   openssl rand -base64 48
 *
 * If the key is unset, the service degrades to plaintext (dev only) and logs a
 * warning. In production, the app refuses to start without the key.
 */
@Injectable()
export class EncryptionService implements OnModuleInit {
  private readonly logger = new Logger(EncryptionService.name);
  private encryptionKey: Buffer | null = null;
  private initialized = false;
  private initError: Error | null = null;

  constructor(private config: ConfigService) {}

  async onModuleInit() {
    try {
      const rawKey = this.config.get('ENCRYPTION_MASTER_KEY');
      const env = this.config.get('NODE_ENV') || 'development';

      if (!rawKey) {
        if (env === 'production') {
          this.initError = new Error(
            'ENCRYPTION_MASTER_KEY must be set in production for field-level encryption. ' +
              'Generate one with: openssl rand -base64 48',
          );
          throw this.initError;
        }
        this.logger.warn(
          'ENCRYPTION_MASTER_KEY not set — sensitive fields will be stored plaintext (dev only).',
        );
        this.initialized = true;
        return;
      }

      if (rawKey.length < 32) {
        this.initError = new Error('ENCRYPTION_MASTER_KEY must be at least 32 characters');
        throw this.initError;
      }

      // Derive a 32-byte key from the master key using scrypt.
      this.encryptionKey = (await scryptAsync(rawKey, 'kolab-encryption-v1', 32)) as Buffer;
      this.initialized = true;
      this.logger.log('Field-level encryption initialised.');
    } catch (e: any) {
      this.initError = e;
      this.logger.error(`EncryptionService failed to initialise: ${e.message}`);
      // In production, we want to fail fast. In dev, we degrade gracefully.
      if (this.config.get('NODE_ENV') === 'production') {
        throw e;
      }
    }
  }

  /** Check if encryption is ready. Throws in production if not initialised. */
  private requireReady() {
    if (!this.initialized) {
      throw new Error('Encryption service not initialised');
    }
    if (this.initError) {
      throw this.initError;
    }
    if (!this.encryptionKey) {
      throw new Error('Encryption key not derived');
    }
  }

  /** Encrypt a plaintext string. Returns base64(iv + ciphertext + authTag). */
  async encrypt(plaintext: string): Promise<string> {
    this.requireReady();
    const iv = randomBytes(16);
    const cipher = createCipheriv('aes-256-gcm', this.encryptionKey!, iv);
    const ciphertext = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);
    const authTag = cipher.getAuthTag();

    return Buffer.concat([iv, ciphertext, authTag]).toString('base64');
  }

  /** Decrypt a base64-encoded ciphertext produced by encrypt(). */
  async decrypt(ciphertextB64: string): Promise<string> {
    this.requireReady();
    const data = Buffer.from(ciphertextB64, 'base64');
    if (data.length < 32) {
      throw new Error('Ciphertext too short');
    }
    const iv = data.subarray(0, 16);
    const authTag = data.subarray(data.length - 16);
    const ciphertext = data.subarray(16, data.length - 16);

    const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey!, iv);
    decipher.setAuthTag(authTag);

    return Buffer.concat([
      decipher.update(ciphertext),
      decipher.final(),
    ]).toString('utf8');
  }

  /** Encrypt, returning the same string if encryption is not initialised (dev passthrough). */
  async encryptOrPassthrough(plaintext: string | null | undefined): Promise<string | null | undefined> {
    if (plaintext == null) return plaintext;
    if (!this.initialized || this.initError) return plaintext;
    return this.encrypt(plaintext);
  }

  /** Decrypt, returning the same string if encryption is not initialised (dev passthrough). */
  async decryptOrPassthrough(ciphertextB64: string | null | undefined): Promise<string | null | undefined> {
    if (ciphertextB64 == null) return ciphertextB64;
    if (!this.initialized || this.initError) return ciphertextB64;
    return this.decrypt(ciphertextB64);
  }

  /** Check if encryption is available (for health checks). */
  isReady(): boolean {
    return this.initialized && !this.initError && !!this.encryptionKey;
  }
}
