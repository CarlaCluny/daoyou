import { Module } from '@nestjs/common';
import {
  AdminSecretRealmsController,
  SecretRealmsController,
} from './secret-realms.controller.js';

@Module({
  controllers: [SecretRealmsController, AdminSecretRealmsController],
})
export class SecretRealmsModule {}
