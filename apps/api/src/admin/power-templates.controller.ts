import {
  AdminPowerTemplateApplySchema,
  AdminPowerTemplateHistorySchema,
  AdminPowerTemplatePlayersSchema,
  AdminPowerTemplateRestoreSchema,
  AdminPowerTemplateSelectionSchema,
  type AdminPowerTemplateApply,
  type AdminPowerTemplateRestore,
  type AdminPowerTemplateSelection,
} from '@daoyou/contracts/admin/power-templates';
import { Controller, Get, HttpCode, Post, UseFilters } from '@nestjs/common';
import { InventoryError } from '@server/inventory/operations.js';
import type { AuthUser } from '@server/lib/auth/types.js';
import { redisLockErrorResponse } from '@server/lib/http/errors.js';
import { isRedisLockContention } from '@server/lib/redis/lock.js';
import { PlayerCommandIdempotencyError } from '@server/player/application/state/CommandExecutors.js';
import {
  AdminPowerTemplateError,
  applyAdminPowerTemplate,
  getAdminPowerTemplateCatalog,
  listAdminPowerTemplateHistory,
  previewAdminPowerTemplate,
  restoreAdminPowerTemplate,
  searchAdminPowerTemplatePlayers,
} from '@server/power-templates/application/AdminPowerTemplateService.js';
import { ZodError } from 'zod';
import { Access, CurrentUser } from '../auth/access.js';
import { apiErrorFilter } from '../http/error-filter.js';
import { FirstQuery } from '../http/first-query.js';
import { JsonBody } from '../http/json-body.js';
import { ZodPipe } from '../http/zod.pipe.js';

const failure = (error: string, status: number) =>
  Response.json({ success: false, error }, { status });

const PowerTemplateErrors = apiErrorFilter((error) => {
  if (error instanceof ZodError || error instanceof SyntaxError)
    return failure('请求参数不正确，请检查玩家、境界和预览信息', 400);
  if (error instanceof InventoryError) return failure(error.message, 409);
  if (error instanceof AdminPowerTemplateError)
    return failure(error.message, error.status);
  if (error instanceof PlayerCommandIdempotencyError)
    return failure(error.message, 409);
  if (isRedisLockContention(error))
    return failure('角色正在执行其他操作，请稍后重试', 409);
  const lock = redisLockErrorResponse(error);
  if (lock) return lock;
  console.error('[admin-power-template]', error);
  return failure('战力模板操作失败，请稍后重试', 500);
});

@Controller('api/admin/power-templates')
@Access('admin')
@UseFilters(PowerTemplateErrors)
export class AdminPowerTemplatesController {
  @Get('catalog')
  catalog() {
    return { success: true, data: getAdminPowerTemplateCatalog() };
  }

  @Get('players')
  async players(
    @FirstQuery(new ZodPipe(AdminPowerTemplatePlayersSchema))
    query: { q: string },
  ) {
    return {
      success: true,
      data: { players: await searchAdminPowerTemplatePlayers(query.q) },
    };
  }

  @Get('history')
  async history(
    @FirstQuery(new ZodPipe(AdminPowerTemplateHistorySchema))
    query: { cultivatorId: string },
  ) {
    return {
      success: true,
      data: {
        history: await listAdminPowerTemplateHistory(query.cultivatorId),
      },
    };
  }

  @Post('preview')
  @HttpCode(200)
  async preview(
    @JsonBody(new ZodPipe(AdminPowerTemplateSelectionSchema))
    input: AdminPowerTemplateSelection,
  ) {
    return { success: true, data: await previewAdminPowerTemplate(input) };
  }

  @Post('apply')
  @HttpCode(200)
  async apply(
    @CurrentUser() user: AuthUser,
    @JsonBody(new ZodPipe(AdminPowerTemplateApplySchema))
    input: AdminPowerTemplateApply,
  ) {
    return {
      success: true,
      data: await applyAdminPowerTemplate(input, user.id),
    };
  }

  @Post('restore')
  @HttpCode(200)
  async restore(
    @CurrentUser() user: AuthUser,
    @JsonBody(new ZodPipe(AdminPowerTemplateRestoreSchema))
    input: AdminPowerTemplateRestore,
  ) {
    return {
      success: true,
      data: await restoreAdminPowerTemplate(input, user.id),
    };
  }
}
