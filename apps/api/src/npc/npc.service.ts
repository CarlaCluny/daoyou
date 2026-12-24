import { Inject, Injectable } from '@nestjs/common';
import { AuctionApplicationService } from '@server/auction/application/AuctionApplicationService.js';
import { AuctionOperations } from '@server/auction/application/AuctionService.js';
import { DungeonApplicationService } from '@server/dungeon/application/DungeonApplicationService.js';
import { DungeonFlowService } from '@server/dungeon/application/flow/DungeonFlowService.js';
import { PlayerMailApplicationService } from '@server/mail/application/PlayerMailApplicationService.js';
import { runNpcTickJob } from './application/NpcScheduler.js';

@Injectable()
export class NpcService {
  constructor(
    @Inject(AuctionApplicationService)
    private readonly auction: AuctionApplicationService,
    @Inject(AuctionOperations)
    private readonly auctionCache: AuctionOperations,
    @Inject(PlayerMailApplicationService)
    private readonly mail: PlayerMailApplicationService,
    @Inject(DungeonApplicationService)
    private readonly dungeon: DungeonApplicationService,
    @Inject(DungeonFlowService)
    private readonly dungeonState: DungeonFlowService,
  ) {}

  tick(requestedAt?: Date) {
    return runNpcTickJob(
      {
        auction: this.auction,
        auctionCache: this.auctionCache,
        mail: this.mail,
        dungeon: this.dungeon,
        dungeonState: this.dungeonState,
      },
      requestedAt,
    );
  }
}
