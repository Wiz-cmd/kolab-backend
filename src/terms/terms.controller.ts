import {
  Body,
  Controller,
  Get,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { TermsService } from './terms.service';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import { CurrentUser } from '../common/current-user.decorator';

class AcceptDto {}

@ApiTags('terms')
@Controller('terms')
export class TermsController {
  constructor(private terms: TermsService) {}

  @ApiOperation({ summary: 'Current terms version + user acceptance status' })
  @Get('status')
  @UseGuards(JwtAuthGuard)
  status(@CurrentUser('id') userId: string) {
    return this.terms.status(userId);
  }

  @ApiOperation({ summary: 'Accept current Terms of Service and Privacy Policy' })
  @Post('accept')
  @UseGuards(JwtAuthGuard)
  accept(@CurrentUser('id') userId: string, @Body() _dto: AcceptDto) {
    return this.terms.accept(userId);
  }
}
