import {
  AuthChoiceCard,
  AuthPageShell,
  toErrorMessage,
  useAuthFeedback,
} from '@app/components/auth';
import { ButtonLink } from '@app/components/design-system/button';

import { useAuth, type AuthActionError } from '@app/lib/auth/authContext';
import { clientEnv } from '@app/lib/env';
import { useState } from 'react';

export default function SignupRoute() {
  const { signInWithGitHub, signInWithLinuxDo } = useAuth();
  const { dialogOutlet, showErrorDialog } = useAuthFeedback();
  const [loading, setLoading] = useState<'GitHub' | 'LINUX DO' | null>(null);

  const handleSocialSignIn = async (
    provider: 'GitHub' | 'LINUX DO',
    signIn: typeof signInWithGitHub,
  ) => {
    setLoading(provider);

    try {
      const { error } = await signIn('/game');

      if (error) {
        throw error;
      }
    } catch (error) {
      setLoading(null);
      showErrorDialog(
        toErrorMessage(error as AuthActionError, `${provider} 登录失败`),
        '登录失败',
      );
    }
  };

  return (
    <>
      <AuthPageShell
        title="【注册】"
        lead="选择一种注册方式。"
        footer={
          <div className="flex items-center justify-center gap-2">
            <span className="text-ink-secondary">已有账号？</span>
            <ButtonLink href="/login" variant="primary">
              去登录
            </ButtonLink>
          </div>
        }
      >
        <div className="space-y-3">
          <AuthChoiceCard
            href="/login/email?source=signup"
            title="邮箱验证码"
            description="通过邮箱验证码注册，验证后会自动登录。"
            accent="primary"
          />
          <AuthChoiceCard
            href="/signup/password"
            title="密码注册"
            description="使用邮箱和密码创建账号，并通过验证邮件激活。"
          />
          <AuthChoiceCard
            onClick={() => handleSocialSignIn('GitHub', signInWithGitHub)}
            disabled={loading !== null}
            title={loading === 'GitHub' ? 'GitHub 登录中……' : 'GitHub 登录'}
            description="已有 GitHub 账号时可直接登录并创建账号。"
          />
          {clientEnv.linuxDoLogin ? (
            <AuthChoiceCard
              onClick={() => handleSocialSignIn('LINUX DO', signInWithLinuxDo)}
              disabled={loading !== null}
              title={
                loading === 'LINUX DO' ? 'LINUX DO 登录中……' : 'LINUX DO 登录'
              }
              description="使用 LINUX DO 社区账号直接登录并创建账号。"
            />
          ) : null}
        </div>
      </AuthPageShell>
      {dialogOutlet}
    </>
  );
}
