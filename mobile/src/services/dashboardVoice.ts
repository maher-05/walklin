import { fetch as expoFetch } from 'expo/fetch';
import { File } from 'expo-file-system';
import { transcriptionBody } from './aiApi';
import { apiRequest } from './walklinApi';

export type VoiceAction = 'approve' | 'reject';
type Language = 'en' | 'fr';
type Uncertainty = 'low_evidence' | 'unrecognized' | 'mismatched_confirmation' | 'reused_audio';
type Challenge = { action: VoiceAction; id: string; expiresAt: number };

async function request(id: string, token: string, uri: string, language: Language, signal: AbortSignal, challenge?: Challenge) {
  const body = transcriptionBody(uri, 4 * 1024 * 1024, () => {});
  body.append('language', language);
  if (challenge) body.append('confirmation_id', challenge.id);
  const route = challenge ? 'confirm' : 'interpret';
  const reply = await apiRequest<Record<string, unknown>>(
    `/mobile/dashboard-connection-requests/${encodeURIComponent(id)}/voice/${route}`,
    { method: 'POST', body, signal, expectedStatus: 200 }, token, 30000, expoFetch,
  );
  if (reply?.request_id !== id) throw new Error('Invalid voice response.');
  return reply;
}

function uncertain(reply: Record<string, unknown>, valid: readonly Uncertainty[]) {
  if (reply.status !== 'uncertain' || reply.recognized_action !== null || !valid.some(reason => reason === reply.reason)) {
    throw new Error('Invalid voice response.');
  }
  return { status: 'uncertain' as const, reason: reply.reason as Uncertainty };
}

export async function interpretDashboardVoice(id: string, token: string, uri: string, language: Language, signal: AbortSignal) {
  const reply = await request(id, token, uri, language, signal);
  if (reply.status === 'uncertain' && reply.confirmation_id === null && reply.confirmation_expires_at === null) {
    return uncertain(reply, ['low_evidence', 'unrecognized']);
  }
  const expiresAt = typeof reply.confirmation_expires_at === 'string' ? Date.parse(reply.confirmation_expires_at) : NaN;
  if (reply.status !== 'awaiting_confirmation' || (reply.recognized_action !== 'approve' && reply.recognized_action !== 'reject') ||
      typeof reply.confirmation_id !== 'string' || reply.confirmation_id.length < 16 || reply.confirmation_id.length > 128 ||
      !Number.isFinite(expiresAt) || reply.reason !== null) throw new Error('Invalid voice response.');
  return { status: 'awaiting_confirmation' as const, challenge: { action: reply.recognized_action, id: reply.confirmation_id, expiresAt } satisfies Challenge };
}

export async function confirmDashboardVoice(id: string, token: string, uri: string, language: Language, signal: AbortSignal, challenge: Challenge) {
  const reply = await request(id, token, uri, language, signal, challenge);
  if (reply.status === 'uncertain' && reply.link_id === null) {
    return uncertain(reply, ['low_evidence', 'unrecognized', 'mismatched_confirmation', 'reused_audio']);
  }
  if (reply.recognized_action === challenge.action && reply.reason === null &&
      (challenge.action === 'approve' ? reply.status === 'approved' && typeof reply.link_id === 'string' && !!reply.link_id :
        reply.status === 'rejected' && reply.link_id === null)) {
    return { status: 'decided' as const, action: challenge.action };
  }
  throw new Error('Invalid voice response.');
}

export function discardDashboardRecording(uri: string) {
  try { new File(uri).delete(); } catch { /* The cache file may already be gone. */ }
}
