import {
  getValidatedJson,
  getValidatedQuery,
  redisLockErrorResponse,
  requireAdmin,
  validateJson,
  validateQuery,
} from '@server/lib/hono/middleware';
import type { AppEnv } from '@server/lib/hono/types';
import { isRedisLockContention } from '@server/lib/redis/lock';
import {
  AdminPowerTemplateError,
  applyAdminPowerTemplate,
  getAdminPowerTemplateCatalog,
  listAdminPowerTemplateHistory,
  previewAdminPowerTemplate,
  restoreAdminPowerTemplate,
  searchAdminPowerTemplatePlayers,
} from '@server/lib/services/AdminPowerTemplateService';
import { PlayerCommandIdempotencyError } from '@server/lib/services/CommandExecutors';
import { InventoryError } from '@server/lib/services/InventoryService';
import {
  AdminPowerTemplateApplySchema,
  AdminPowerTemplateHistorySchema,
  AdminPowerTemplatePlayersSchema,
  AdminPowerTemplateRestoreSchema,
  AdminPowerTemplateSelectionSchema,
  type AdminPowerTemplateApply,
  type AdminPowerTemplateRestore,
  type AdminPowerTemplateSelection,
} from '@shared/contracts/adminPowerTemplates';
import { Hono } from 'hono';
import { ZodError } from 'zod';
const router = new Hono<AppEnv>();
router.use('*', requireAdmin());
router.onError((error, c) => {
  if (error instanceof ZodError)
    return c.json(
      { success: false, error: '请求参数不正确，请检查玩家、境界和预览信息' },
      400,
    );
  if (error instanceof InventoryError)
    return c.json({ success: false, error: error.message }, 409);
  if (error instanceof AdminPowerTemplateError)
    return c.json({ success: false, error: error.message }, error.status);
  if (error instanceof PlayerCommandIdempotencyError)
    return c.json({ success: false, error: error.message }, 409);
  if (isRedisLockContention(error))
    return c.json(
      { success: false, error: '角色正在执行其他操作，请稍后重试' },
      409,
    );
  const lockResponse = redisLockErrorResponse(error);
  if (lockResponse) return lockResponse;
  console.error('[admin-power-template]', error);
  return c.json({ success: false, error: '战力模板操作失败，请稍后重试' }, 500);
});
router.get('/catalog', (c) =>
  c.json({ success: true, data: getAdminPowerTemplateCatalog() }),
);
router.get(
  '/players',
  validateQuery(AdminPowerTemplatePlayersSchema),
  async (c) =>
    c.json({
      success: true,
      data: {
        players: await searchAdminPowerTemplatePlayers(
          getValidatedQuery<{ q: string }>(c).q,
        ),
      },
    }),
);
router.get(
  '/history',
  validateQuery(AdminPowerTemplateHistorySchema),
  async (c) =>
    c.json({
      success: true,
      data: {
        history: await listAdminPowerTemplateHistory(
          getValidatedQuery<{ cultivatorId: string }>(c).cultivatorId,
        ),
      },
    }),
);
router.post(
  '/preview',
  validateJson(AdminPowerTemplateSelectionSchema),
  async (c) =>
    c.json({
      success: true,
      data: await previewAdminPowerTemplate(
        getValidatedJson<AdminPowerTemplateSelection>(c),
      ),
    }),
);
router.post('/apply', validateJson(AdminPowerTemplateApplySchema), async (c) =>
  c.json({
    success: true,
    data: await applyAdminPowerTemplate(
      getValidatedJson<AdminPowerTemplateApply>(c),
      c.get('user')!.id,
    ),
  }),
);
router.post(
  '/restore',
  validateJson(AdminPowerTemplateRestoreSchema),
  async (c) =>
    c.json({
      success: true,
      data: await restoreAdminPowerTemplate(
        getValidatedJson<AdminPowerTemplateRestore>(c),
        c.get('user')!.id,
      ),
    }),
);
export default router;
