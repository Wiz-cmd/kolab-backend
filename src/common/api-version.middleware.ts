import { Injectable, NestMiddleware, Logger } from '@nestjs/common';
import { Request, Response, NextFunction } from 'express';

/**
 * API Versioning middleware.
 *
 * Supports two versioning strategies:
 *   1. URL path: /api/v1/deals
 *   2. Header: Accept: application/vnd.kolab+json;version=1
 *
 * Defaults to v1 when no version is specified. Adds X-API-Version response
 * header so clients can confirm which version they're hitting.
 */
@Injectable()
export class ApiVersionMiddleware implements NestMiddleware {
  private readonly logger = new Logger(ApiVersionMiddleware.name);
  private readonly supportedVersions = ['1', '2'];
  private readonly defaultVersion = '1';

  use(req: Request, res: Response, next: NextFunction) {
    const version = this.extractVersion(req);
    req.apiVersion = version;

    // Set response header so clients know which version served the request.
    res.setHeader('X-API-Version', version);
    res.setHeader('Deprecation', version === '1' ? 'false' : 'false');

    next();
  }

  private extractVersion(req: Request): string {
    // 1. Check URL path: /api/v1/...
    const pathMatch = req.originalUrl.match(/\/api\/v(\d+)\//);
    if (pathMatch && this.supportedVersions.includes(pathMatch[1])) {
      return pathMatch[1];
    }

    // 2. Check Accept header: application/vnd.kolab+json;version=1
    const accept = req.headers.accept || '';
    const headerMatch = accept.match(/version\s*=\s*(\d+)/i);
    if (headerMatch && this.supportedVersions.includes(headerMatch[1])) {
      return headerMatch[1];
    }

    // 3. Check custom header: X-Kolab-API-Version: 1
    const customHeader = req.headers['x-kolab-api-version'] as string | undefined;
    if (customHeader && this.supportedVersions.includes(customHeader)) {
      return customHeader;
    }

    return this.defaultVersion;
  }
}

declare global {
  namespace Express {
    interface Request {
      apiVersion?: string;
    }
  }
}
