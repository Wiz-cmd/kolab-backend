import {
  Controller,
  Get,
  Patch,
  Post,
  Delete,
  Body,
  Param,
  Query,
  UseGuards,
  HttpCode,
  HttpStatus,
} from '@nestjs/common';
import { IsOptional, IsString, IsUrl, MinLength, IsBoolean, IsDateString, Matches } from 'class-validator';
import { UsersService } from './users.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { TermsGuard } from '../common/terms.guard';
import { EmailVerifiedGuard } from '../common/email-verified.guard';
import { CurrentUser } from '../common/current-user.decorator';
import { PaginationQueryDto } from '../common/dto/pagination-query.dto';
import { ListUsersQueryDto } from './dto/list-users-query.dto';

class UpdateProfileDto {
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @IsOptional()
  @IsString()
  bio?: string;

  @IsOptional()
  @IsString()
  location?: string;

  @IsOptional()
  @IsString()
  rate?: string;

  @IsOptional()
  @IsUrl()
  avatarUrl?: string;

  @IsOptional()
  measurements?: Record<string, any>;

  // E2EE chat public key (SPKI base64). Public by design.
  @IsOptional()
  @IsString()
  publicKey?: string;

  @IsOptional()
  @IsBoolean()
  availableForCollab?: boolean;

  @IsOptional()
  @IsDateString()
  availableUntil?: string;

  @IsOptional()
  @IsBoolean()
  showProfileViews?: boolean;

  @IsOptional()
  @IsString()
  @Matches(/^\+?[0-9\s\-()]{7,20}$/)
  phone?: string;
}

class PortfolioItemDto {
  @IsUrl()
  imageUrl: string;

  @IsOptional()
  @IsString()
  caption?: string;
}

@Controller('users')
export class UsersController {
  constructor(private usersService: UsersService) {}

  @Get()
  findAll(@Query() query: ListUsersQueryDto) {
    return this.usersService.findMany({
      role: query.role,
      location: query.location,
      search: query.search,
      take: query.take,
      skip: query.skip,
    });
  }

  @Get('me')
  @UseGuards(JwtAuthGuard)
  getMe(@CurrentUser('id') id: string) {
    return this.usersService.findMe(id);
  }

  @Get('me/terms')
  @UseGuards(JwtAuthGuard)
  termsStatus(@CurrentUser('id') id: string) {
    return this.usersService.termsStatus(id);
  }

  /** Creators with momentum in a city — used for "Rising in your city". */
  @Get('rising')
  rising(@Query('city') city?: string, @Query('take') take?: string) {
    return this.usersService.rising(city, Math.min(50, Math.max(1, Number(take) || 12)));
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.usersService.findById(id);
  }

  @Patch('me')
  @UseGuards(JwtAuthGuard, TermsGuard, EmailVerifiedGuard)
  updateMe(@CurrentUser('id') id: string, @Body() dto: UpdateProfileDto) {
    return this.usersService.updateProfile(id, dto);
  }

  @Post('me/portfolio')
  @UseGuards(JwtAuthGuard)
  addPortfolio(@CurrentUser('id') id: string, @Body() dto: PortfolioItemDto) {
    return this.usersService.addPortfolioItem(id, dto.imageUrl, dto.caption);
  }

  /** Permanently deletes the caller's account (Play Store requirement). */
  @Delete('me')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  deleteMe(@CurrentUser('id') id: string) {
    return this.usersService.deleteMe(id);
  }

  @Post(':id/follow')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  follow(@CurrentUser('id') meId: string, @Param('id') id: string) {
    return this.usersService.follow(meId, id);
  }

  @Delete(':id/follow')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  unfollow(@CurrentUser('id') meId: string, @Param('id') id: string) {
    return this.usersService.unfollow(meId, id);
  }

  @Get(':id/followers')
  followers(@Param('id') id: string, @Query() query: PaginationQueryDto) {
    return this.usersService.followers(id, { take: query.take, skip: query.skip });
  }

  @Get(':id/following')
  following(@Param('id') id: string, @Query() query: PaginationQueryDto) {
    return this.usersService.following(id, { take: query.take, skip: query.skip });
  }
}
