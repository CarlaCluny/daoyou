import { Controller, Get, Header, HttpException } from '@nestjs/common';
import { getAppSetting } from '@server/lib/repositories/appSettingsRepository.js';
import { z } from 'zod';
import { Access } from '../auth/access.js';

const ReportSchema = z.object({
  retired: z
    .array(
      z.object({
        table: z.enum([
          'wanjiedaoyou_reputation_shop_items',
          'wanjiedaoyou_sect_shop_items',
        ]),
        shopId: z.string().min(1).max(100),
        itemId: z.string().min(1).max(200),
        scenario: z.enum(['draw_gongfa', 'draw_skill']),
        reason: z.string().min(1).max(2000),
      }),
    )
    .max(10000),
});

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

@Controller('api/admin/migration-report')
@Access('admin')
export class AdminMigrationReportController {
  @Get()
  @Header('Cache-Control', 'private, no-store')
  async report() {
    const raw = await getAppSetting('custom-v0415:library-snapshots');
    if (!raw) return { retired: [] };
    // Return only the retirement explanation, never the preserved item snapshots.
    const report = ReportSchema.safeParse(parseJson(raw));
    if (!report.success)
      throw new HttpException(
        { error: '迁移记录格式异常，请核对升级报告。' },
        500,
      );
    return { retired: report.data.retired };
  }
}
