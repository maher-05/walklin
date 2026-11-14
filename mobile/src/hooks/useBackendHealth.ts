import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { checkBackend } from '../services/walklinApi';

/** A serial, bounded probe; authentication and reachability are separate facts. */
export function useBackendHealth() {
  const [status, setStatus] = useState<'checking' | 'online' | 'offline'>('checking');
  const [checkedAt, setCheckedAt] = useState<number | null>(null);
  const refreshRef = useRef<() => void>(() => {});
  useEffect(() => {
    let disposed = false;
    let busy = false;
    let active = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      if (disposed || busy || !active) return;
      clearTimeout(timer); busy = true;
      setStatus(current => current === 'offline' ? 'checking' : current);
      try {
        const response = await checkBackend();
        if (!disposed && active) { setStatus(response.status === 'ok' ? 'online' : 'offline'); setCheckedAt(Date.now()); }
      } catch { if (!disposed && active) { setStatus('offline'); setCheckedAt(Date.now()); } }
      finally { busy = false; if (!disposed && active) timer = setTimeout(() => { void refresh(); }, 15000); }
    }
    refreshRef.current = () => { void refresh(); };
    void refresh();
    const subscription = AppState.addEventListener('change', next => {
      active = next === 'active';
      clearTimeout(timer);
      if (active) void refresh();
    });
    return () => { disposed = true; clearTimeout(timer); subscription.remove(); refreshRef.current = () => {}; };
  }, []);
  return { status, checkedAt, refresh: () => refreshRef.current() };
}
