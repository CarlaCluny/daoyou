import { Toast } from '@app/components/design-system/toast';
import { useCallback, type ReactNode } from 'react';

interface AdminToast {
  message: ReactNode;
  tone?: 'success' | 'danger' | 'warning' | 'default';
  duration?: number;
}

export function useAdminToast() {
  const { add } = Toast.useToastManager();
  const pushToast = useCallback(
    ({ message, tone, duration }: AdminToast) => {
      add({ title: message, type: tone, timeout: duration });
    },
    [add],
  );
  return { pushToast };
}
