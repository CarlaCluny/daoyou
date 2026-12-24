import {
  SpiritStoneDailyQuerySchema,
  SpiritStoneLedgerQuerySchema,
  type SpiritStoneDailyQuery,
  type SpiritStoneLedgerQuery,
} from '@daoyou/contracts/admin/spirit-stones';
import { Controller, Get, UseFilters } from '@nestjs/common';
import {
  getSpiritStoneDaily,
  getSpiritStoneLedger,
} from '@server/spirit-stones/application/SpiritStoneStatisticsService.js';
import { ZodError } from 'zod';
import { Access } from '../auth/access.js';
import { apiErrorFilter } from '../http/error-filter.js';
import { FirstQuery } from '../http/first-query.js';
import { ZodPipe } from '../http/zod.pipe.js';

const SpiritStoneErrors = apiErrorFilter((error) => {
  if (error instanceof ZodError)
    return Response.json(
      { success: false, error: error.issues[0]?.message || '查询参数无效' },
      { status: 400 },
    );
  console.error('[spirit-stone-statistics]', error);
  return Response.json(
    { success: false, error: '灵石统计读取失败，请稍后重试' },
    { status: 500 },
  );
});

@Controller('api/admin/spirit-stones')
@Access('admin')
@UseFilters(SpiritStoneErrors)
export class AdminSpiritStonesController {
  @Get('daily')
  async daily(
    @FirstQuery(new ZodPipe(SpiritStoneDailyQuerySchema))
    query: SpiritStoneDailyQuery,
  ) {
    return { success: true, data: await getSpiritStoneDaily(query) };
  }

  @Get('ledger')
  async ledger(
    @FirstQuery(new ZodPipe(SpiritStoneLedgerQuerySchema))
    query: SpiritStoneLedgerQuery,
  ) {
    return { success: true, data: await getSpiritStoneLedger(query) };
  }
}
