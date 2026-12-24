import type {
  AdminChannel,
  TemplateStatus,
} from '@daoyou/contracts/admin/broadcast';
import { HttpException, Inject, Injectable } from '@nestjs/common';
import { DRIZZLE_DATABASE } from '@server/database/database.service.js';
import type { DbClient } from '@server/lib/drizzle/db.js';
import { adminMessageTemplates } from '@server/lib/drizzle/schema.js';
import { and, desc, eq, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type {
  CreateTemplateSchema,
  UpdateTemplateSchema,
} from './message-templates-input.js';

function assertEmailSubject(channel: string, subject?: string | null) {
  if (channel === 'email' && !subject?.trim())
    throw new HttpException(
      { error: 'email 模板必须提供 subjectTemplate' },
      400,
    );
}

@Injectable()
export class AdminMessageTemplatesService {
  constructor(@Inject(DRIZZLE_DATABASE) private readonly database: DbClient) {}

  list(channel?: AdminChannel, status?: TemplateStatus) {
    const conditions: SQL[] = [];
    if (channel === 'email' || channel === 'game_mail')
      conditions.push(eq(adminMessageTemplates.channel, channel));
    if (status === 'active' || status === 'disabled')
      conditions.push(eq(adminMessageTemplates.status, status));
    return this.database
      .select()
      .from(adminMessageTemplates)
      .where(conditions.length ? and(...conditions) : undefined)
      .orderBy(desc(adminMessageTemplates.createdAt));
  }

  async get(id: string) {
    const [template] = await this.database
      .select()
      .from(adminMessageTemplates)
      .where(eq(adminMessageTemplates.id, id))
      .limit(1);
    if (!template) throw new HttpException({ error: '模板不存在' }, 404);
    return template;
  }

  /** 群发时取用模板：必须频道一致且处于启用状态。 */
  async usable(id: string, channel: AdminChannel) {
    const template = await this.get(id);
    if (template.channel !== channel)
      throw new HttpException({ error: '模板频道不匹配' }, 400);
    if (template.status !== 'active')
      throw new HttpException({ error: '模板已停用' }, 400);
    return template;
  }

  async create(userId: string, input: z.infer<typeof CreateTemplateSchema>) {
    assertEmailSubject(input.channel, input.subjectTemplate);
    const [template] = await this.database
      .insert(adminMessageTemplates)
      .values({ ...input, createdBy: userId, updatedBy: userId })
      .returning();
    return template;
  }

  async update(
    userId: string,
    id: string,
    input: z.infer<typeof UpdateTemplateSchema>,
  ) {
    const template = await this.get(id);
    assertEmailSubject(
      input.channel ?? template.channel,
      input.subjectTemplate ?? template.subjectTemplate,
    );
    const [updated] = await this.database
      .update(adminMessageTemplates)
      .set({ ...input, updatedBy: userId })
      .where(eq(adminMessageTemplates.id, id))
      .returning();
    return updated;
  }

  async toggle(userId: string, id: string) {
    const template = await this.get(id);
    const [updated] = await this.database
      .update(adminMessageTemplates)
      .set({
        status: template.status === 'active' ? 'disabled' : 'active',
        updatedBy: userId,
      })
      .where(eq(adminMessageTemplates.id, id))
      .returning();
    return updated;
  }
}
