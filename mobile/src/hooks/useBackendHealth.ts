import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { checkBackend } from '../services/walklinApi';

type Report = {
  backendUrl?: string | null;
  status: 'checking' | 'online' | 'offline';
  checkedAt: number | null;
  configurationError: boolean;
};

const initialReport: Report = { status: 'checking', checkedAt: null, configurationError: false };

/** A serial, bounded probe; authentication and reachability are separate facts. */
export function useBackendHealth(ready = true, backendUrl?: string | null) {
  const [report, setReport] = useState(initialReport);
  const refreshRef = useRef<() => void>(() => {});
  useEffect(() => {
    if (!ready) return;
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
      setReport(current => current.backendUrl !== backendUrl ? { ...initialReport, backendUrl } :
        current.status === 'offline' ? { ...current, status: 'checking' } : current);
      try {
        const response = await checkBackend(controller.signal);
        if (!disposed && active && !controller.signal.aborted) {
          setReport({ backendUrl, status: response.status === 'ok' ? 'online' : 'offline',
            checkedAt: Date.now(), configurationError: false });
        }
      } catch (error) {
        if (!disposed && active && !controller.signal.aborted && !(error instanceof Error && error.name === 'RequestCancelledError')) {
          setReport({ backendUrl, status: 'offline', checkedAt: Date.now(),
            configurationError: error instanceof Error && error.name === 'ApiConfigurationError' });
        }
      } finally {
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
  }, [ready, backendUrl]);
  const current = report.backendUrl === backendUrl ? report : initialReport;
  return { ...current, refresh: () => refreshRef.current() };
}
