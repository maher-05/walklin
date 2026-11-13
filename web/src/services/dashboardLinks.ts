import { request } from './api.ts';
import { parseRequest, parseLink, parseList, parseSession, type PhoneLink } from './linkContract.ts';
export async function generateApproval(token: string, signal?: AbortSignal) {
  return parseRequest(await request('/dashboard/link-requests', token, { method: 'POST', body: '{}', signal, expectedStatus: 201 }), true);
}
export async function approvalStatus(token: string, id: string, signal?: AbortSignal) {
  return parseRequest(await request(`/dashboard/link-requests/${encodeURIComponent(id)}`, token, { signal }));
}
export async function linkedPhones(token: string, signal?: AbortSignal) {
  return parseList(await request('/dashboard/links', token, { signal }), 'links', item => parseLink<PhoneLink>(item, false));
}
export async function activeSessions(token: string, signal?: AbortSignal) {
  return parseList(await request('/dashboard/active-sessions', token, { signal }), 'sessions', parseSession);
}
