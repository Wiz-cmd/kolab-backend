import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { TermsService } from './terms.service';
import { TermsController } from './terms.controller';

@Module({
  imports: [PrismaModule],
  providers: [TermsService],
  controllers: [TermsController],
  exports: [TermsService],
})
export class TermsModule {}
