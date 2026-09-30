import { getReadinessStatus } from '@server/lib/health/readiness';
import type { AppEnv } from '@server/lib/hono/types';
import accountRouter from '@server/routes/api/account.router';
import adminRouter from '@server/routes/api/admin';
import alchemyFormulasRouter from '@server/routes/api/alchemy-formulas.router';
import arenaRouter from '@server/routes/api/arena.router';
import auctionRouter from '@server/routes/api/auction.router';
import battleMatchesRouter from '@server/routes/api/battle-matches.router';
import battleRecordsRouter from '@server/routes/api/battle-records.router';
import betBattlesRouter from '@server/routes/api/bet-battles.router';
import blackMarketRouter from '@server/routes/api/black-market.router';
import captchaRouter from '@server/routes/api/captcha.router';
import communityRouter from '@server/routes/api/community.router';
import craftRouter from '@server/routes/api/craft.router';
import cultivatorRouter from '@server/routes/api/cultivator.router';
import cultivatorsRouter from '@server/routes/api/cultivators.router';
import divineFortuneRouter from '@server/routes/api/divine-fortune.router';
import dungeonRouter from '@server/routes/api/dungeon.router';
import enemiesRouter from '@server/routes/api/enemies.router';
import fateReshapeRouter from '@server/routes/api/fate-reshape.router';
import feedbackRouter from '@server/routes/api/feedback.router';
import friendsRouter from '@server/routes/api/friends.router';
import generateCharacterRouter from '@server/routes/api/generate-character.router';
import generateFatesRouter from '@server/routes/api/generate-fates.router';
import identityReshapeRouter from '@server/routes/api/identity-reshape.router';
import manualDrawRouter from '@server/routes/api/manual-draw.router';
import marketRouter from '@server/routes/api/market.router';
import productsRouter from '@server/routes/api/products.router';
import rankingsRouter from '@server/routes/api/rankings.router';
import realtimeRouter from '@server/routes/api/realtime.router';
import reputationShopRouter from '@server/routes/api/reputation-shop.router';
import saveCharacterRouter from '@server/routes/api/save-character.router';
import secretRealmsRouter from '@server/routes/api/secret-realms.router';
import sectsRouter from '@server/routes/api/sects.router';
import spiritFieldRouter from '@server/routes/api/spirit-field.router';
import sponsorshipRouter from '@server/routes/api/sponsorship.router';
import tasksRouter from '@server/routes/api/tasks.router';
import towerRouter from '@server/routes/api/tower.router';
import worldChatRouter from '@server/routes/api/world-chat.router';
import playerRouter from '@server/routes/player.router';
import { Hono } from 'hono';

const apiRouter = new Hono<AppEnv>();

// Liveness intentionally avoids DB, Redis, NATS and worker dependency checks.
apiRouter.get('/live', (c) => {
  c.header('Cache-Control', 'no-store');
  return c.json({ success: true, message: 'OK' });
});

apiRouter.get('/health-check', readinessHandler);
apiRouter.get('/ready', readinessHandler);

async function readinessHandler(c: import('hono').Context<AppEnv>) {
  c.header('Cache-Control', 'no-store');
  const status = await getReadinessStatus();
  return c.json(
    {
      ...status,
      ...(status.success
        ? { message: 'OK' }
        : { error: 'Service unavailable' }),
    },
    status.success ? 200 : 503,
  );
}

apiRouter.route('/player', playerRouter);
apiRouter.route('/account', accountRouter);
apiRouter.route('/admin', adminRouter);
apiRouter.route('/alchemy', alchemyFormulasRouter);
apiRouter.route('/auction', auctionRouter);
apiRouter.route('/arena', arenaRouter);
apiRouter.route('/battle-records', battleRecordsRouter);
apiRouter.route('/battle-matches', battleMatchesRouter);
apiRouter.route('/bet-battles', betBattlesRouter);
apiRouter.route('/black-market', blackMarketRouter);
apiRouter.route('/captcha', captchaRouter);
apiRouter.route('/community', communityRouter);
apiRouter.route('/craft', craftRouter);
apiRouter.route('/cultivator', cultivatorRouter);
apiRouter.route('/cultivators', cultivatorsRouter);
apiRouter.route('/divine-fortune', divineFortuneRouter);
apiRouter.route('/dungeon', dungeonRouter);
apiRouter.route('/enemies', enemiesRouter);
apiRouter.route('/fate-reshape', fateReshapeRouter);
apiRouter.route('/identity-reshape', identityReshapeRouter);
apiRouter.route('/feedback', feedbackRouter);
apiRouter.route('/friends', friendsRouter);
apiRouter.route('/generate-character', generateCharacterRouter);
apiRouter.route('/generate-fates', generateFatesRouter);
apiRouter.route('/manual-draw', manualDrawRouter);
apiRouter.route('/market', marketRouter);
apiRouter.route('/rankings', rankingsRouter);
apiRouter.route('/realtime', realtimeRouter);
apiRouter.route('/reputation-shop', reputationShopRouter);
apiRouter.route('/save-character', saveCharacterRouter);
apiRouter.route('/tasks', tasksRouter);
apiRouter.route('/tower', towerRouter);
apiRouter.route('/sects', sectsRouter);
apiRouter.route('/sponsorship', sponsorshipRouter);
apiRouter.route('/spirit-field', spiritFieldRouter);
apiRouter.route('/v2/products', productsRouter);
apiRouter.route('/world-chat', worldChatRouter);

apiRouter.route('/secret-realms', secretRealmsRouter);

export default apiRouter;
