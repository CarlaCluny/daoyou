import {
  Controller,
  HttpCode,
  HttpException,
  Inject,
  Post,
  UseFilters,
} from '@nestjs/common';
import type { AuthUser } from '@server/lib/auth/types.js';
import type { ZodType } from 'zod';
import { Access, CurrentUser } from '../auth/access.js';
import { JsonBody } from '../http/json-body.js';
import { AdminErrors } from './admin-errors.js';
import {
  EmailBroadcastSchema,
  GameMailBroadcastSchema,
} from './broadcast-input.js';
import { AdminBroadcastService } from './broadcast.service.js';

function parse<T>(schema: ZodType<T>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success)
    throw new HttpException(
      { error: '参数错误', details: parsed.error.flatten() },
      400,
    );
  return parsed.data;
}

@Controller('api/admin/broadcast')
@Access('admin')
@UseFilters(AdminErrors)
export class AdminBroadcastController {
  constructor(
    @Inject(AdminBroadcastService)
    private readonly broadcast: AdminBroadcastService,
  ) {}

  @Post('email')
  @HttpCode(200)
  email(@JsonBody({ fallback: null }) body: unknown) {
    return this.broadcast.email(parse(EmailBroadcastSchema, body));
  }

  @Post('game-mail')
  @HttpCode(200)
  gameMail(
    @CurrentUser() user: AuthUser,
    @JsonBody({ fallback: null }) body: unknown,
  ) {
    return this.broadcast.gameMail(
      user.id,
      parse(GameMailBroadcastSchema, body),
    );
  }
}
