import { request } from './api.ts';
import { poll } from './polling.ts';

export type BackendStatus = 'checking' | 'online' | 'offline';
export function watchBackend(onStatus: (status: BackendStatus) => void, api = request) {
  onStatus('checking');
  return poll(async signal => {
    const response = await api<{ status: string }>('/health', '', { signal });
    if (!signal.aborted) onStatus(response?.status === 'ok' ? 'online' : 'offline');
  }, () => { onStatus('offline'); return 10000; }, 10000);
}
