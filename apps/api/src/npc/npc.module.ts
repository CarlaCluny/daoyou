import { Module } from '@nestjs/common';
import { AuctionModule } from '@server/auction/auction.module.js';
import { DungeonModule } from '@server/dungeon/dungeon.module.js';
import { MailModule } from '@server/mail/mail.module.js';
import { NpcAdminController } from './npc-admin.controller.js';
import { NpcService } from './npc.service.js';

@Module({
  imports: [AuctionModule, DungeonModule, MailModule],
  controllers: [NpcAdminController],
  providers: [NpcService],
  exports: [NpcService],
})
export class NpcModule {}
