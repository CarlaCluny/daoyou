import {
  Inject,
  Module,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { registerRuntimeReadiness } from '@server/lib/health/readiness.js';
import { SecretRealmMatcher } from './application/SecretRealmMatcher.js';

/** 匹配线程随应用启停，并计入就绪检查。 */
@Module({
  providers: [
    { provide: SecretRealmMatcher, useFactory: () => new SecretRealmMatcher() },
  ],
  exports: [SecretRealmMatcher],
})
export class SecretRealmMatcherModule
  implements OnApplicationBootstrap, OnApplicationShutdown
{
  constructor(
    @Inject(SecretRealmMatcher) private readonly matcher: SecretRealmMatcher,
  ) {}

  onApplicationBootstrap() {
    registerRuntimeReadiness('secretRealmMatcher', () => this.matcher.health());
  }

  onApplicationShutdown() {
    this.matcher.close();
  }
}
