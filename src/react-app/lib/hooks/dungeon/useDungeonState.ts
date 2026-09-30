import { DungeonState } from '@shared/lib/dungeon/types';
import { useCallback, useEffect, useRef, useState } from 'react';

/** Load the active run before allowing a new entrance; never turn a failed read into an empty run. */
export function useDungeonState(hasCultivator: boolean) {
  const [state, setState] = useState<DungeonState | null>(null);
  const [loading, setLoading] = useState(hasCultivator);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    if (!hasCultivator) {
      setLoading(false);
      setState(null);
      setError(null);
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError(null);
    const timeout = window.setTimeout(() => controller.abort(), 15000);
    try {
      const res = await fetch('/api/dungeon/state', {
        signal: controller.signal,
        cache: 'no-store',
      });
      const data = await res.json();
      if (!res.ok || data.error)
        throw new Error(data.error || '获取副本状态失败');
      if (request.current !== controller) return;
      setState(data.state ?? null);
    } catch (e) {
      if (request.current !== controller) return;
      setError(
        controller.signal.aborted
          ? '副本进度同步超时，请重试。'
          : e instanceof Error
            ? e.message
            : '获取副本状态失败',
      );
    } finally {
      clearTimeout(timeout);
      if (request.current === controller) setLoading(false);
    }
  }, [hasCultivator]);

  useEffect(() => {
    // Synchronize the remote run when the character becomes available; block entry until it resolves.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
    return () => {
      request.current?.abort();
      request.current = null;
    };
  }, [refresh]);

  return { state, setState, loading, error, refresh };
}
