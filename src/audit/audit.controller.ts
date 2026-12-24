import {
  Controller,
  Get,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, IsInt, Min, Max } from 'class-validator';
import { Type } from 'class-transformer';
import { Role } from '@prisma/client';
import { AuditService } from './audit.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { Roles } from '../common/roles.decorator';
import { CurrentUser } from '../common/current-user.decorator';

class ListAuditLogsDto {
  @IsOptional()
  @IsString()
  actorId?: string;

  @IsOptional()
  @IsString()
  targetId?: string;

  @IsOptional()
  @IsString()
  action?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  take?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  skip?: number;
}

@ApiTags('audit')
@ApiBearerAuth()
@Controller('admin/audit')
@UseGuards(JwtAuthGuard)
@Roles(Role.ADMIN)
export class AuditController {
  constructor(private audit: AuditService) {}

  @ApiOperation({ summary: 'List admin audit logs (admin only)' })
  @Get()
  list(@Query() dto: ListAuditLogsDto, @CurrentUser('id') actorId: string) {
    return this.audit.list({
      actorId: dto.actorId,
      targetId: dto.targetId,
      action: dto.action,
      take: dto.take,
      skip: dto.skip,
    });
  }
}
