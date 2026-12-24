import { Module } from '@nestjs/common';
import { UploadsController } from './uploads.controller';
import { VirusScanService } from './uploads.controller';
import { StorageModule } from '../storage/storage.module';

@Module({
  imports: [StorageModule],
  controllers: [UploadsController],
  providers: [VirusScanService],
})
export class UploadsModule {}
