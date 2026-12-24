import {
  LINUXDO_PROVIDER_ID,
  linuxDoPlaceholderEmail,
} from '@daoyou/contracts/linuxdo';
import { getRuntimeEnvironment } from '@server/lib/config/environment.js';
import type { GenericOAuthConfig } from 'better-auth/plugins/generic-oauth';
import { z } from 'zod';

const ProfileSchema = z.object({
  id: z.union([z.number().int().positive(), z.string().regex(/^[1-9]\d*$/)]),
  username: z.string().trim().min(1),
  name: z.string().nullish(),
  active: z.boolean().nullish(),
});

/** 未配置密钥时返回空数组，登录方式不启用。 */
export function getLinuxDoProviderConfigs(): GenericOAuthConfig[] {
  const env = getRuntimeEnvironment();
  const clientId = env.LINUXDO_CLIENT_ID?.trim();
  const clientSecret = env.LINUXDO_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) return [];
  const base = env.LINUXDO_CONNECT_URL.replace(/\/+$/, '');

  return [
    {
      providerId: LINUXDO_PROVIDER_ID,
      name: 'LINUX DO',
      clientId,
      clientSecret,
      authorizationUrl: `${base}/oauth2/authorize`,
      tokenUrl: `${base}/oauth2/token`,
      authentication: 'basic',
      async getUserInfo(tokens) {
        const response = await fetch(`${base}/api/user`, {
          headers: {
            Accept: 'application/json',
            Authorization: `Bearer ${tokens.accessToken}`,
          },
          signal: AbortSignal.timeout(10_000),
        });
        if (!response.ok) return null;
        const profile = ProfileSchema.safeParse(await response.json());
        if (!profile.success || profile.data.active === false) return null;
        const { username, name } = profile.data;
        const id = String(profile.data.id);
        // 只认论坛 id，不采信返回的邮箱，避免按邮箱并入他人账号。
        return {
          id,
          name: name?.trim() || username,
          email: linuxDoPlaceholderEmail(id),
          emailVerified: true,
        };
      },
    },
  ];
}
