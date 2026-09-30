import { requireAdmin } from '@server/lib/hono/middleware';
import type { AppEnv } from '@server/lib/hono/types';
import { publishScheduledBackgroundCommand } from '@server/lib/mq/backgroundCommandPublisher';
import {
  createNpcActors,
  getNpcDashboard,
  NpcAdminError,
  updateNpcActor,
  updateNpcSettings,
} from '@server/lib/services/npc/NpcAdminService';
import {
  NpcActorUpdateSchema,
  NpcCreateSchema,
  NpcSettingsUpdateSchema,
} from '@shared/contracts/npcActors';
import { Hono } from 'hono';
import { z, ZodError } from 'zod';
const router = new Hono<AppEnv>();
router.use('*', requireAdmin());
router.onError((error, c) => {
  if (error instanceof NpcAdminError)
    return c.json({ error: error.message }, error.status);
  if (error instanceof ZodError || error instanceof SyntaxError)
    return c.json({ error: '请求参数格式错误' }, 400);
  console.error('[admin-npc] request failed', error);
  return c.json({ error: '暂时无法处理请求，请刷新核对最新状态后重试' }, 503);
});
router.get('/', async (c) => c.json(await getNpcDashboard()));
router.post('/', async (c) => {
  const input = NpcCreateSchema.parse(await c.req.json());
  await createNpcActors(c.get('user')!.id, input.count, input.requestId);
  return c.json({ success: true }, 201);
});
router.patch('/settings', async (c) => {
  const { version, ...settings } = NpcSettingsUpdateSchema.parse(
    await c.req.json(),
  );
  await updateNpcSettings(c.get('user')!.id, settings, version);
  return c.json({ success: true });
});
router.post('/tick', async (c) => {
  await publishScheduledBackgroundCommand('npc.tick');
  return c.json({ success: true }, 202);
});
router.patch('/:id', async (c) => {
  const id = z.uuid().parse(c.req.param('id'));
  const { enabled, version } = NpcActorUpdateSchema.parse(await c.req.json());
  await updateNpcActor(c.get('user')!.id, id, enabled, version);
  return c.json({ success: true });
});
export default router;
