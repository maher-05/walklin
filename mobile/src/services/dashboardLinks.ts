import { apiRequest } from './walklinApi';
import { approvalCode, parsePreview, parseLink, parseList, type DashboardLink } from './linkContract';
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
