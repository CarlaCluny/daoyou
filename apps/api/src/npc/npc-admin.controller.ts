import {
  NpcActorUpdateSchema,
  NpcCreateSchema,
  NpcSettingsUpdateSchema,
} from '@daoyou/contracts/admin/npc-actors';
import {
  Controller,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  UseFilters,
} from '@nestjs/common';
import type { AuthUser } from '@server/lib/auth/types.js';
import { publishScheduledBackgroundCommand } from '@server/lib/mq/backgroundCommandPublisher.js';
import { z, ZodError } from 'zod';
import { Access, CurrentUser } from '../auth/access.js';
import { apiErrorFilter } from '../http/error-filter.js';
import { JsonBody } from '../http/json-body.js';
import { ZodPipe } from '../http/zod.pipe.js';
import {
  createNpcActors,
  getNpcDashboard,
  NpcAdminError,
  updateNpcActor,
  updateNpcSettings,
} from './application/NpcAdminService.js';

const NpcAdminErrors = apiErrorFilter((error) => {
  if (error instanceof NpcAdminError)
    return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof ZodError || error instanceof SyntaxError)
    return Response.json({ error: '请求参数格式错误' }, { status: 400 });
  console.error('[admin-npc] request failed', error);
  return Response.json(
    { error: '暂时无法处理请求，请刷新核对最新状态后重试' },
    { status: 503 },
  );
});

@Controller('api/admin/npc-actors')
@Access('admin')
@UseFilters(NpcAdminErrors)
export class NpcAdminController {
  @Get()
  dashboard() {
    return getNpcDashboard();
  }

  @Post()
  async create(
    @CurrentUser() user: AuthUser,
    @JsonBody(new ZodPipe(NpcCreateSchema))
    input: z.infer<typeof NpcCreateSchema>,
  ) {
    await createNpcActors(user.id, input.count, input.requestId);
    return { success: true };
  }

  @Patch('settings')
  async settings(
    @CurrentUser() user: AuthUser,
    @JsonBody(new ZodPipe(NpcSettingsUpdateSchema))
    input: z.infer<typeof NpcSettingsUpdateSchema>,
  ) {
    const { version, ...settings } = input;
    await updateNpcSettings(user.id, settings, version);
    return { success: true };
  }

  @Post('tick')
  @HttpCode(202)
  async tick() {
    await publishScheduledBackgroundCommand('npc.tick');
    return { success: true };
  }

  @Patch(':id')
  async actor(
    @CurrentUser() user: AuthUser,
    @Param('id', new ZodPipe(z.uuid())) id: string,
    @JsonBody(new ZodPipe(NpcActorUpdateSchema))
    input: z.infer<typeof NpcActorUpdateSchema>,
  ) {
    await updateNpcActor(user.id, id, input.enabled, input.version);
    return { success: true };
  }
}
