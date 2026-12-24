import type { AuctionApplicationService } from '@server/auction/application/AuctionApplicationService.js';
import type { AuctionOperations } from '@server/auction/application/AuctionService.js';
import type { DungeonApplicationService } from '@server/dungeon/application/DungeonApplicationService.js';
import type { DungeonFlowService } from '@server/dungeon/application/flow/DungeonFlowService.js';
import type { PlayerMailApplicationService } from '@server/mail/application/PlayerMailApplicationService.js';

/** The same application services players use; NPC actions get no private shortcut. */
export type NpcServices = {
  auction: Pick<AuctionApplicationService, 'executeAuctionListCommand'>;
  auctionCache: Pick<AuctionOperations, 'clearCache'>;
  mail: Pick<PlayerMailApplicationService, 'claimCultivatorMail'>;
  dungeon: Pick<DungeonApplicationService, 'executeDungeonCommand'>;
  dungeonState: Pick<DungeonFlowService, 'getState'>;
};
