import type {
  AdminChannel,
  TemplateStatus,
} from '@daoyou/contracts/admin/broadcast';
import {
  Controller,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  UseFilters,
} from '@nestjs/common';
import type { AuthUser } from '@server/lib/auth/types.js';
import { z } from 'zod';
import { Access, CurrentUser } from '../auth/access.js';
import { FirstQuery } from '../http/first-query.js';
import { JsonBody } from '../http/json-body.js';
import { ZodPipe } from '../http/zod.pipe.js';
import { AdminErrors } from './admin-errors.js';
import {
  CreateTemplateSchema,
  UpdateTemplateSchema,
} from './message-templates-input.js';
import { AdminMessageTemplatesService } from './message-templates.service.js';

@Controller('api/admin/templates')
@Access('admin')
@UseFilters(AdminErrors)
export class AdminMessageTemplatesController {
  constructor(
    @Inject(AdminMessageTemplatesService)
    private readonly templates: AdminMessageTemplatesService,
  ) {}

  @Get()
  async list(
    @FirstQuery('channel') channel?: string,
    @FirstQuery('status') status?: string,
  ) {
    return {
      templates: await this.templates.list(
        channel as AdminChannel | undefined,
        status as TemplateStatus | undefined,
      ),
    };
  }

  @Post()
  @HttpCode(200)
  async create(
    @CurrentUser() user: AuthUser,
    @JsonBody(new ZodPipe(CreateTemplateSchema))
    input: z.infer<typeof CreateTemplateSchema>,
  ) {
    return {
      success: true,
      template: await this.templates.create(user.id, input),
    };
  }

  @Get(':id')
  async get(@Param('id', ParseUUIDPipe) id: string) {
    return { template: await this.templates.get(id) };
  }

  @Patch(':id')
  async update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @JsonBody(new ZodPipe(UpdateTemplateSchema))
    input: z.infer<typeof UpdateTemplateSchema>,
  ) {
    return {
      success: true,
      template: await this.templates.update(user.id, id, input),
    };
  }

  @Post(':id/toggle')
  @HttpCode(200)
  async toggle(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return {
      success: true,
      template: await this.templates.toggle(user.id, id),
    };
  }
}
