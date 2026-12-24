export const LINUXDO_PROVIDER_ID = 'linuxdo';

/** LINUX DO 账号没有可信邮箱，用不可投递的保留域名占位。 */
const PLACEHOLDER_DOMAIN = 'linuxdo.invalid';

export function linuxDoPlaceholderEmail(id: string) {
  return `${id}@${PLACEHOLDER_DOMAIN}`;
}

export function isLinuxDoPlaceholderEmail(email: string | null | undefined) {
  return (
    email?.trim().toLowerCase().endsWith(`@${PLACEHOLDER_DOMAIN}`) ?? false
  );
}
