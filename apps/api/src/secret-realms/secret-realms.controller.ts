import {
  SecretRealmParamsSchema,
  SecretRealmToggleSchema,
} from '@daoyou/game-rules/secret-realms/requests';
import {
  Controller,
  Get,
  Param,
  Patch,
  Post,
  UseFilters,
} from '@nestjs/common';
import type { ActiveCultivatorRef, AuthUser } from '@server/lib/auth/types.js';
import { z, ZodError } from 'zod';
import { Access, CurrentCultivator, CurrentUser } from '../auth/access.js';
import { apiErrorFilter } from '../http/error-filter.js';
import { JsonBody } from '../http/json-body.js';
import { ZodPipe } from '../http/zod.pipe.js';
import {
  listSecretRealms,
  SecretRealmError,
  toggleSecretRealm,
} from './application/SecretRealmService.js';

const SecretRealmErrors = apiErrorFilter((error) => {
  if (error instanceof SecretRealmError)
    return Response.json({ error: error.message }, { status: error.status });
  if (error instanceof ZodError || error instanceof SyntaxError)
    return Response.json({ error: '请求参数格式错误' }, { status: 400 });
  console.error('[secret-realm]', error);
  return Response.json(
    { error: '秘境暂时无法处理，请稍后重试' },
    { status: 500 },
  );
});

@Controller('api/secret-realms')
@Access('active')
@UseFilters(SecretRealmErrors)
export class SecretRealmsController {
  @Get()
  list(@CurrentCultivator() cultivator: ActiveCultivatorRef) {
    return listSecretRealms(cultivator.cultivatorId);
  }

  /** 旧客户端的入场、领奖入口；挑战统一走副本。 */
  @Post(':id/:action')
  retired() {
    throw new SecretRealmError(
      '请从副本入口挑战；击败全部守卫与首领后自动结算奖励。',
    );
  }
}

@Controller('api/admin/secret-realms')
@Access('admin')
@UseFilters(SecretRealmErrors)
export class AdminSecretRealmsController {
  @Get()
  list() {
    return listSecretRealms();
  }

  @Patch(':id')
  update(
    @CurrentUser() user: AuthUser,
    @Param(new ZodPipe(SecretRealmParamsSchema))
    params: z.infer<typeof SecretRealmParamsSchema>,
    @JsonBody(new ZodPipe(SecretRealmToggleSchema))
    input: z.infer<typeof SecretRealmToggleSchema>,
  ) {
    return toggleSecretRealm(
      params.id,
      input.enabled,
      input.version,
      user.id,
      input.rewards,
    );
  }
}
