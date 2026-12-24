import {
  Controller,
  Injectable,
  Logger,
  Post,
  UseInterceptors,
  UploadedFile,
  UseGuards,
  BadRequestException,
  Get,
  Query,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import { ConfigService } from '@nestjs/config';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TermsGuard } from '../common/terms.guard';
import { EmailVerifiedGuard } from '../common/email-verified.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { StorageService } from '../storage/storage.service';
import { PrismaService } from '../prisma/prisma.service';

/**
 * Virus scan integration point. Connect to ClamAV (clamdscan) or a cloud
 * scanning API (Cloudinary has built-in scanning, AWS Lambda + ClamAV, etc.).
 * Returns true when the file is clean, throws when infected.
 */
@Injectable()
export class VirusScanService {
  private readonly logger = new Logger(VirusScanService.name);

  async scan(buffer: Buffer, filename: string): Promise<boolean> {
    // TODO: Integrate with ClamAV (clamdscan socket) or cloud scanning API.
    // Example: send buffer to ClamAV daemon, return true if "OK", throw if "FOUND".
    // For now, always pass (no scanning configured).
    this.logger.debug(`Virus scan skipped for ${filename} (no scanner configured)`);
    return true;
  }
}

const ALLOWED = ['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'video/mp4', 'video/quicktime'];

const MAX_IMAGE_BYTES = 15 * 1024 * 1024; // 15 MB
const MAX_VIDEO_BYTES = 50 * 1024 * 1024; // 50 MB (short Frames clips)

// Per-user daily upload cap (availability / storage-exhaustion guard).
const MAX_USER_UPLOAD_BYTES_DAY = 250 * 1024 * 1024; // 250 MB / user / day

@Controller('uploads')
export class UploadsController {
  private readonly uploadsByUser = new Map<string, { bytes: number; day: string }>();

  constructor(
    private config: ConfigService,
    private storage: StorageService,
    private prisma: PrismaService,
    private virusScan: VirusScanService,
  ) {}

  @Post()
  @UseGuards(JwtAuthGuard, TermsGuard, EmailVerifiedGuard)
  @UseInterceptors(
    FileInterceptor('file', {
      storage: memoryStorage(),
      limits: { fileSize: MAX_VIDEO_BYTES },
      fileFilter: (_req, file, cb) => {
        if (!ALLOWED.includes(file.mimetype)) {
          return cb(new BadRequestException('Unsupported file type') as any, false);
        }
        cb(null, true);
      },
    }),
  )
  async upload(@UploadedFile() file: Express.Multer.File, @CurrentUser('id') userId: string) {
    if (!file) throw new BadRequestException('No file uploaded');
    if (file.mimetype.startsWith('image/') && file.size > MAX_IMAGE_BYTES) {
      throw new BadRequestException('Images must be 15 MB or smaller');
    }

    this.enforceDailyQuota(userId, file.size);

    // Virus scan before processing. Infected files are rejected.
    const clean = await this.virusScan.scan(file.buffer, file.originalname);
    if (!clean) {
      throw new BadRequestException('File failed security scan');
    }

    // Verify the real content (magic bytes) matches the declared type, then
    // re-encode images. The stored key uses a server-chosen safe extension, so
    // a malicious file can never be stored/served as scriptable HTML or SVG.
    const detected = this.storage.validateFile(file);
    const processed = await this.storage.processImage(file.buffer, detected.contentType);
    const key = this.storage.buildKey(processed.contentType);
    const { url } = await this.storage.put(key, processed.buffer, processed.contentType);

    return {
      url,
      key,
      filename: key,
      mimetype: processed.contentType,
      size: processed.buffer.length,
      originalSize: file.size,
      storage: this.storage.mode,
      uploadedBy: userId,
    };
  }

  private enforceDailyQuota(userId: string, bytes: number) {
    const day = new Date().toISOString().slice(0, 10);
    const rec = this.uploadsByUser.get(userId);
    const usedToday = rec && rec.day === day ? rec.bytes : 0;
    if (usedToday + bytes > MAX_USER_UPLOAD_BYTES_DAY) {
      throw new BadRequestException('Daily upload limit reached, try again tomorrow');
    }
    this.uploadsByUser.set(userId, { bytes: usedToday + bytes, day });

    // Bounded cleanup so the map never grows without limit.
    if (this.uploadsByUser.size > 10_000) {
      for (const [k, v] of this.uploadsByUser) {
        if (v.day !== day) this.uploadsByUser.delete(k);
      }
    }
  }

  /** Return a short-lived presigned read URL for a private object.
   * Only the user who owns the resource referencing the key may presign it. */
  @Get('presign')
  @UseGuards(JwtAuthGuard, TermsGuard, EmailVerifiedGuard)
  async presign(@Query('key') key: string, @CurrentUser('id') userId: string) {
    if (!key) throw new BadRequestException('key required');

    // Verify the key is referenced by a resource owned by this user.
    const owned = await this.prisma.$queryRawUnsafe(
      `SELECT 1 FROM (
        SELECT imageUrl AS url FROM posts WHERE authorId = $1
        UNION ALL SELECT videoUrl FROM posts WHERE authorId = $1
        UNION ALL SELECT imageUrl FROM portfolio_items WHERE userId = $1
        UNION ALL SELECT imageUrl FROM hotspots WHERE createdById = $1
        UNION ALL SELECT idUrl FROM verifications WHERE userId = $1
        UNION ALL SELECT proofUrl FROM verifications WHERE userId = $1
        UNION ALL SELECT coverUrl FROM users WHERE id = $1
        UNION ALL SELECT avatarUrl FROM users WHERE id = $1
      ) u WHERE url LIKE $2
      LIMIT 1`,
      userId,
      `%${key}%`,
    );

    if (!owned || (owned as any[]).length === 0) {
      throw new BadRequestException('You do not own this file');
    }

    return this.storage.presignedGet(key);
  }
}
