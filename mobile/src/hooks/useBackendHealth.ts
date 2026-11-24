import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { checkBackend } from '../services/walklinApi';

/** A serial, bounded probe; authentication and reachability are separate facts. */
export function useBackendHealth() {
  const [status, setStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const [configurationError, setConfigurationError] = useState(false);
  const refreshRef = useRef<() => void>(() => {});
  useEffect(() => {
    let disposed = false;
    let busy = false;
    let active = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let timer: ReturnType<typeof setTimeout> | undefined;
    let request: AbortController | undefined;
    async function refresh() {
      if (disposed || busy || !active) return;
      clearTimeout(timer); busy = true;
      const controller = new AbortController();
      request = controller;
      setStatus(current => current === 'offline' ? 'checking' : current);
      try {
        const response = await checkBackend(controller.signal);
        if (!disposed && active && !controller.signal.aborted) { setStatus(response.status === 'ok' ? 'online' : 'offline'); setCheckedAt(Date.now()); }
      } catch (error) {
        if (!disposed && active && !controller.signal.aborted) {
          setStatus('offline');
          setCheckedAt(Date.now());
          setConfigurationError(error instanceof Error && error.name === 'ApiConfigurationError');
        }
      }
      finally {
        busy = false;
        if (!disposed && active) {
          if (controller.signal.aborted) void refresh();
          else timer = setTimeout(() => { void refresh(); }, 15000);
        }
      }
    }
    refreshRef.current = () => { void refresh(); };
    void refresh();
    const subscription = AppState.addEventListener('change', next => {
      active = next === 'active';
      clearTimeout(timer);
      if (!active) request?.abort();
      if (active) void refresh();
    });
    return () => { disposed = true; request?.abort(); clearTimeout(timer); subscription.remove(); refreshRef.current = () => {}; };
  }, []);
  return { status, checkedAt, configurationError, refresh: () => refreshRef.current() };
}
