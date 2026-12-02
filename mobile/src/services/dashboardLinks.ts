import { apiRequest } from './walklinApi';
import { approvalCode, parsePreview, parseLink, parseList, type DashboardLink } from './linkContract';
export type DashboardRequest = {
  request_id: string;
  dashboard_name: string;
  expires_at: string;
  status: 'pending';
};

export function isPendingRequest(item: DashboardRequest, now = Date.now()): boolean {
  return item.status === 'pending' && Date.parse(item.expires_at) > now;
}

export async function getDashboardRequests(token: string, signal: AbortSignal) {
  const response = await apiRequest<{ requests: DashboardRequest[] }>('/mobile/dashboard-connection-requests', { signal }, token, 8000);
  if (!Array.isArray(response?.requests) || response.requests.some(item =>
    !item || typeof item.request_id !== 'string' || !item.request_id ||
    typeof item.dashboard_name !== 'string' || !item.dashboard_name ||
    typeof item.expires_at !== 'string' || !Number.isFinite(Date.parse(item.expires_at)) || item.status !== 'pending')) {
    throw new Error('Invalid dashboard request list.');
  }
  return response.requests;
}

export async function decideDashboardRequest(token: string, requestId: string, decision: 'approve' | 'reject', signal: AbortSignal) {
  await apiRequest(`/mobile/dashboard-connection-requests/${encodeURIComponent(requestId)}/${decision}`,
    { method: 'POST', expectedStatus: decision === 'approve' ? 201 : 204, signal }, token, 8000);
}
export async function previewDashboard(token: string, code: string) {
  approvalCode(code);
  return parsePreview(await apiRequest('/mobile/dashboard-links/preview', { method: 'POST', body: JSON.stringify({ approval_code: code }), expectedStatus: 200 }, token));
}
export async function approveDashboard(token: string, code: string) {
  approvalCode(code);
  const link = parseLink<DashboardLink>(await apiRequest('/mobile/dashboard-links/approve', { method: 'POST', body: JSON.stringify({ approval_code: code }), expectedStatus: 201 }, token), true);
  if (link.status !== 'active') throw new Error('Invalid approval response.');
  return link;
}
export async function listDashboards(token: string) {
  return parseList(await apiRequest('/mobile/dashboard-links', {}, token), 'links', item => parseLink<DashboardLink>(item, true));
}
export async function revokeDashboard(token: string, linkId: string) {
  await apiRequest(`/mobile/dashboard-links/${encodeURIComponent(linkId)}`, { method: 'DELETE', expectedStatus: 204 }, token);
}

export type ConversationPermission = {
  link_id: string;
  dashboard_device_id: string;
  dashboard_name: string;
  enabled: boolean;
  interactive_enabled: boolean;
};

export async function getConversationPermissions(token: string, sessionId: string): Promise<ConversationPermission[]> {
  const result = await apiRequest<{ session_id: string; links: ConversationPermission[] }>(
    `/mobile/sessions/${encodeURIComponent(sessionId)}/conversation-sharing`, {}, token,
  );
  if (result?.session_id !== sessionId || !Array.isArray(result.links) || result.links.some(item =>
    !item || typeof item.link_id !== 'string' || typeof item.dashboard_device_id !== 'string' ||
    typeof item.dashboard_name !== 'string' ||
    typeof item.enabled !== 'boolean' || typeof item.interactive_enabled !== 'boolean')) {
    throw new Error('Invalid conversation permission response.');
  }
  return result.links;
}

export async function updateConversationPermissions(
  token: string,
  sessionId: string,
  linkId: string,
  enabled: boolean,
  interactiveEnabled: boolean,
) {
  const result = await apiRequest<{ session_id: string; link_id: string; enabled: boolean; interactive_enabled: boolean }>(
    `/mobile/sessions/${encodeURIComponent(sessionId)}/conversation-sharing`,
    { method: 'PUT', body: JSON.stringify({ link_id: linkId, enabled, interactive_enabled: interactiveEnabled }) },
    token,
  );
  if (result?.session_id !== sessionId || result.link_id !== linkId ||
      typeof result.enabled !== 'boolean' || typeof result.interactive_enabled !== 'boolean') {
    throw new Error('Invalid conversation permission update.');
  }
  return result;
}
