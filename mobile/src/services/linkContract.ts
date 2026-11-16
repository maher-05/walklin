// API Contract V1. Runtime guards reject malformed successful responses.
export type LinkStatus = 'active' | 'revoked';
export type DashboardLink = { link_id: string; dashboard_device_id: string; dashboard_name: string; approved_at: string; status: LinkStatus };
export type PhoneLink = { link_id: string; phone_device_id: string; phone_name: string; approved_at: string; status: LinkStatus };
export type LinkRequestStatus = { request_id: string; expires_at: string; status: 'pending' | 'approved' | 'expired' | 'cancelled'; link_id?: string | null };
export type LinkRequest = LinkRequestStatus & { approval_code: string; expires_in_seconds: number };
export type LinkPreview = { request_id: string; dashboard_device_id: string; dashboard_name: string; expires_at: string; status: 'pending' };
export type ActiveSession = { session_id: string; link_id: string; phone_name: string; started_at: string; language: string; stream_state: 'ready' | 'waiting_for_publisher' };
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid backend response.');
  return value as Record<string, unknown>;
}
export function fields(value: unknown, names: string[]) {
  const item = record(value);
  for (const name of names) if (typeof item[name] !== 'string' || !item[name]) throw new Error('Invalid backend response.');
  return item;
}
export function date(value: unknown): void {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) throw new Error('Invalid backend date.');
}
export function approvalCode(value: string): void {
  if (!/^\d{8}$/.test(value)) throw new Error('Approval code must contain eight digits.');
}
export function remainingSeconds(expiresAt: string, now = Date.now()): number {
  return Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
}
export function parseRequest(value: unknown, creation: true): LinkRequest;
export function parseRequest(value: unknown, creation?: false): LinkRequestStatus;
export function parseRequest(value: unknown, creation = false): LinkRequestStatus | LinkRequest {
  const item = fields(value, ['request_id', 'expires_at', 'status']); date(item.expires_at);
  if (!['pending', 'approved', 'expired', 'cancelled'].includes(String(item.status))) throw new Error('Invalid approval status.');
  if (creation) {
    if (typeof item.approval_code !== 'string') throw new Error('Invalid approval response.');
    approvalCode(item.approval_code);
    if (item.status !== 'pending' || typeof item.expires_in_seconds !== 'number' || !Number.isFinite(item.expires_in_seconds) || item.expires_in_seconds <= 0) throw new Error('Invalid approval response.');
  }
  if (item.link_id !== undefined && item.link_id !== null && (typeof item.link_id !== 'string' || !item.link_id)) throw new Error('Invalid link ID.');
  const result: LinkRequestStatus = {
    request_id: item.request_id as string,
    expires_at: item.expires_at as string,
    status: item.status as LinkRequestStatus['status'],
    ...(item.link_id !== undefined ? { link_id: item.link_id as string | null } : {}),
  };
  return creation ? { ...result, approval_code: item.approval_code as string, expires_in_seconds: item.expires_in_seconds as number } : result;
}
export function parsePreview(value: unknown): LinkPreview {
  const item = fields(value, ['request_id', 'dashboard_device_id', 'dashboard_name', 'expires_at']); date(item.expires_at);
  if (item.status !== 'pending' || remainingSeconds(String(item.expires_at)) === 0) throw new Error('Approval expired.');
  return item as unknown as LinkPreview;
}
export function parseLink<T extends DashboardLink | PhoneLink>(value: unknown, mobile: boolean): T {
  const item = fields(value, ['link_id', mobile ? 'dashboard_device_id' : 'phone_device_id', mobile ? 'dashboard_name' : 'phone_name', 'approved_at', 'status']);
  date(item.approved_at);
  if (!['active', 'revoked'].includes(String(item.status))) throw new Error('Invalid link status.');
  return item as unknown as T;
}
export function parseList<T>(value: unknown, key: string, parse: (item: unknown) => T): T[] {
  const items = record(value)[key];
  if (!Array.isArray(items)) throw new Error('Invalid backend list.');
  return items.map(parse);
}
export function parseSession(value: unknown): ActiveSession {
  const item = fields(value, ['session_id', 'link_id', 'phone_name', 'started_at', 'language', 'stream_state']); date(item.started_at);
  if (!['ready', 'waiting_for_publisher'].includes(String(item.stream_state))) throw new Error('Invalid stream state.');
  return item as unknown as ActiveSession;
}
export function eligibleSessions(sessions: ActiveSession[], links: PhoneLink[]): ActiveSession[] {
  const authorized = new Set(links.filter(link => link.status === 'active').map(link => link.link_id));
  return sessions.filter(session => session.stream_state === 'ready' && authorized.has(session.link_id));
}
export function chooseSession(sessions: ActiveSession[], selected: string): string {
  return sessions.some(session => session.session_id === selected) ? selected : sessions.length === 1 ? sessions[0].session_id : '';
}
