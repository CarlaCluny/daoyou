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
import { Navigate, useSearchParams } from 'react-router';

export default function LoginRoute() {
  const [searchParams] = useSearchParams();
  const resetToken = searchParams.get('token');

  if (resetToken) {
    return (
      <Navigate
        to={`/reset-password?token=${encodeURIComponent(resetToken)}`}
        replace
      />
    );
  }

  return <LoginChoicePage failed={searchParams.has('error')} />;
}

function LoginChoicePage({ failed }: { failed: boolean }) {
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
        title="【登录】"
        lead={
          failed
            ? '第三方登录未完成，请重试或换一种登录方式。'
            : '选择一种登录方式。'
        }
        footer={
          <div className="flex flex-wrap items-center justify-center gap-2">
            <span className="text-ink-secondary">还没有账号？</span>
            <ButtonLink href="/signup" variant="primary">
              去注册
            </ButtonLink>
            <span className="text-ink-secondary/50 px-1" aria-hidden="true">
              ·
            </span>
            <span className="text-ink-secondary">忘记密码？</span>
            <ButtonLink href="/forgot-password" variant="secondary">
              找回密码
            </ButtonLink>
          </div>
        }
      >
        <div className="space-y-3">
          <AuthChoiceCard
            href="/login/email"
            title="邮箱验证码"
            description="通过邮箱验证码登录。首次使用该邮箱时会自动注册。"
            accent="primary"
          />
          <AuthChoiceCard
            href="/login/password"
            title="密码登录"
            description="使用邮箱和密码登录。"
          />
          <AuthChoiceCard
            onClick={() => handleSocialSignIn('GitHub', signInWithGitHub)}
            disabled={loading !== null}
            title={loading === 'GitHub' ? 'GitHub 登录中……' : 'GitHub 登录'}
            description="已有 GitHub 账号时可直接登录。"
          />
          {clientEnv.linuxDoLogin ? (
            <AuthChoiceCard
              onClick={() => handleSocialSignIn('LINUX DO', signInWithLinuxDo)}
              disabled={loading !== null}
              title={
                loading === 'LINUX DO' ? 'LINUX DO 登录中……' : 'LINUX DO 登录'
              }
              description="使用 LINUX DO 社区账号登录。首次登录时会自动注册。"
            />
          ) : null}
        </div>
      </AuthPageShell>
      {dialogOutlet}
    </>
  );
}
