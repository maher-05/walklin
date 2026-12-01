import { request } from './api';

export type AvailablePhone = { device_id: string; device_name: string; session_active: boolean };
export type ConnectionRequest = { request_id: string; claim_secret: string; expires_at: string; status: 'pending' };
export type ClaimStatus = 'pending' | 'approved' | 'rejected' | 'expired' | 'cancelled';

export async function availablePhones(signal: AbortSignal): Promise<AvailablePhone[]> {
  const result = await request<{ phones: AvailablePhone[] }>('/dashboard/available-phones', '', { signal, credentials: 'omit', redirect: 'error' });
  if (!Array.isArray(result?.phones) || result.phones.some(phone => !phone ||
      typeof phone.device_id !== 'string' || !phone.device_id || typeof phone.device_name !== 'string' ||
      typeof phone.session_active !== 'boolean')) throw new Error('Invalid phone list.');
  return result.phones;
}

export async function createConnection(phoneId: string, dashboardName: string): Promise<ConnectionRequest> {
  const result = await request<ConnectionRequest>('/dashboard/connection-requests', '', {
    method: 'POST', credentials: 'omit', redirect: 'error', expectedStatus: 201,
    body: JSON.stringify({ mobile_device_id: phoneId, dashboard_name: dashboardName }),
  });
  if (result?.status !== 'pending' || typeof result.request_id !== 'string' || !result.request_id ||
      typeof result.claim_secret !== 'string' || result.claim_secret.length < 32 ||
      !Number.isFinite(Date.parse(result.expires_at))) throw new Error('Invalid connection request.');
  return result;
}

function send<T>(connection: ConnectionRequest, action: 'claim' | 'cancel', signal?: AbortSignal) {
  return request<T>(`/dashboard/connection-requests/${encodeURIComponent(connection.request_id)}/${action}`, '', {
    method: 'POST', credentials: 'omit', redirect: 'error', expectedStatus: action === 'cancel' ? 204 : 200, signal,
    body: JSON.stringify({ claim_secret: connection.claim_secret }),
  });
}

export async function claimConnection(connection: ConnectionRequest, signal: AbortSignal) {
  const result = await send<{ status: ClaimStatus; credentials: { access_token: string; token_type: string; device_id: string; expires_in_seconds: number } | null; link_id: string | null }>(connection, 'claim', signal);
  if (result?.status === 'approved' && typeof result.link_id === 'string' && result.link_id &&
      result.credentials?.token_type === 'bearer' && typeof result.credentials.device_id === 'string' &&
      result.credentials.device_id && typeof result.credentials.access_token === 'string' && result.credentials.access_token &&
      Number.isFinite(result.credentials.expires_in_seconds) && result.credentials.expires_in_seconds > 0) {
    return { status: result.status, token: result.credentials.access_token };
  }
  if (result && ['pending', 'rejected', 'expired', 'cancelled'].includes(result.status) &&
      result.credentials === null && result.link_id === null) {
    return { status: result.status, token: null };
  }
  throw new Error('Invalid authorization response.');
}

export function cancelConnection(connection: ConnectionRequest) {
  return send<void>(connection, 'cancel');
}
