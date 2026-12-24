import { Controller, Get, Header, HttpException } from '@nestjs/common';
import { getReadinessStatus } from '@server/lib/health/readiness.js';
import { Access } from '../auth/access.js';

@Controller('api')
@Access('public')
export class HealthController {
  /** Process liveness only; never coupled to a dependency outage. */
  @Get('live')
  @Header('Cache-Control', 'no-store')
  live() {
    return { success: true, status: 'live' };
  }

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  ready() {
    return this.readiness();
  }

  /** Kept for existing monitors. */
  @Get('health-check')
  @Header('Cache-Control', 'no-store')
  health() {
    return this.readiness();
  }

  private async readiness() {
    const status = await getReadinessStatus();
    if (status.success) return { message: 'OK', ...status };
    throw new HttpException(
      { error: '服务暂未就绪，请稍后重试', ...status },
      503,
    );
  }
}
