import { apiRequest } from './walklinApi';

/** One unprompted warning produced by the backend from YOLO detections. */
export type ProactiveAlert = {
  alert_id: number;
  label: string;
  text: string;
  language: string;
  confidence: number;
  area_ratio: number;
  proximity: 'near' | 'very_near' | string;
  created_at: string;
  source_frame_captured_at: string | null;
};

export type ProactiveAlertsResponse = {
  session_id: string;
  check: 'checked' | 'rate_limited' | 'no_frame' | 'stale_frame' | 'busy' | 'unavailable';
  alerts: ProactiveAlert[];
  limitation: string;
};

export const PROACTIVE_POLL_MS = 2000;

export async function getProactiveAlerts(sessionId: string, token: string, after: number, signal?: AbortSignal) {
  const path = `/sessions/${encodeURIComponent(sessionId)}/alerts?after=${Math.max(0, Math.floor(after))}`;
  return apiRequest<ProactiveAlertsResponse>(path, { signal }, token, 8000);
}

/** Newest alert the phone should speak now; older unspoken ones are skipped (stale). */
export function nextAlertToSpeak(alerts: ProactiveAlert[], lastSpokenId: number): ProactiveAlert | null {
  const fresh = alerts.filter(item => item.alert_id > lastSpokenId);
  return fresh.length ? fresh[fresh.length - 1] : null;
}
