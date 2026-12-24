import { Controller, Get, UseGuards } from '@nestjs/common';
import { ApiTags, ApiBearerAuth, ApiOperation } from '@nestjs/swagger';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { DataExportService } from './data-export.service';

@ApiTags('data-export')
@ApiBearerAuth()
@Controller('users/export')
@UseGuards(JwtAuthGuard)
export class DataExportController {
  constructor(private exportService: DataExportService) {}

  @ApiOperation({ summary: 'Export all personal data (POPIA / GDPR right to access)' })
  @Get()
  async export(@CurrentUser('id') userId: string) {
    return this.exportService.exportUserData(userId);
  }
}
