import {
  Controller,
  Get,
  Patch,
  Post,
  Body,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { IsIn, IsNumber, IsOptional, IsString, MinLength } from 'class-validator';
import { Role } from '@prisma/client';
import { AdminService } from './admin.service';
import { Roles } from '../common/roles.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { Request } from 'express';

export class BanUserDto {
  @IsString()
  @MinLength(1)
  reason: string;
}

export class AdjustBalanceDto {
  @IsNumber()
  amount: number;

  @IsOptional()
  @IsString()
  reason?: string;
}

export class ResolveReportDto {
  @IsString()
  @MinLength(1)
  resolution: string;

  @IsOptional()
  @IsIn(['dismiss', 'warn', 'ban'])
  action?: 'dismiss' | 'warn' | 'ban';
}

@Controller('admin')
@UseGuards(JwtAuthGuard)
@Roles(Role.ADMIN)
export class AdminController {
  constructor(private admin: AdminService) {}

  @Post('users/:id/ban')
  ban(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: BanUserDto,
    @Req() req: Request,
  ) {
    return this.admin.banUser(adminId, id, dto.reason, req.ip, req.headers['user-agent']);
  }

  @Post('users/:id/unban')
  unban(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Req() req: Request,
  ) {
    return this.admin.unbanUser(adminId, id, req.ip, req.headers['user-agent']);
  }

  @Post('posts/:id/delete')
  deletePost(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() body: { note?: string },
    @Req() req: Request,
  ) {
    return this.admin.deletePost(adminId, id, body.note, req.ip, req.headers['user-agent']);
  }

  @Post('users/:id/balance')
  adjustBalance(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: AdjustBalanceDto,
    @Req() req: Request,
  ) {
    return this.admin.adjustBalance(adminId, id, dto.amount, dto.reason, req.ip, req.headers['user-agent']);
  }

  @Patch('reports/:id/resolve')
  resolveReport(
    @CurrentUser('id') adminId: string,
    @Param('id') id: string,
    @Body() dto: ResolveReportDto,
    @Req() req: Request,
  ) {
    return this.admin.resolveReport(adminId, id, dto.resolution, dto.action, req.ip, req.headers['user-agent']);
  }

  @Get('disputes')
  disputes(@Query() query: PaginationQueryDto) {
    return this.admin.listDisputes({ take: query.take, skip: query.skip });
  }
}
