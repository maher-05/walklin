import { request } from './api.ts';

export type ConversationEvent = {
  event_id: number;
  exchange_id: string;
  session_id: string;
  role: 'user' | 'assistant';
  text: string;
  timestamp: string;
  provider?: string | null;
  capability?: string | null;
  uncertainty?: string | null;
  processing_ms?: number | null;
  cloud_used?: boolean | null;
  request_id?: string | null;
  status: 'submitted' | 'completed' | 'failed';
};

export type ConversationPage = {
  session_id: string;
  events: ConversationEvent[];
  next_cursor: number | null;
  has_more: boolean;
};

export type DashboardAnswer = {
  request_id: string;
  session_id: string;
  source_frame_captured_at: string;
  answer: string;
  language: string;
  capability: string;
  uncertainty: string;
  processing_ms: number;
};

function parseEvent(value: unknown): ConversationEvent {
  if (!value || typeof value !== 'object') throw new Error('Invalid conversation event.');
  const item = value as Record<string, unknown>;
  if (!Number.isInteger(item.event_id) || typeof item.exchange_id !== 'string' ||
      typeof item.session_id !== 'string' || !['user', 'assistant'].includes(String(item.role)) ||
      typeof item.text !== 'string' || !item.text.trim() || typeof item.timestamp !== 'string' ||
      !Number.isFinite(Date.parse(item.timestamp)) || !['submitted', 'completed', 'failed'].includes(String(item.status))) {
    throw new Error('Invalid conversation event.');
  }
  return item as unknown as ConversationEvent;
}

export async function getConversation(token: string, sessionId: string, after: number | null, signal?: AbortSignal) {
  const query = after === null ? '' : `?after=${encodeURIComponent(String(after))}`;
  const result = await request<ConversationPage>(`/dashboard/sessions/${encodeURIComponent(sessionId)}/conversation${query}`, token, { signal });
  if (result?.session_id !== sessionId || !Array.isArray(result.events) ||
      (result.next_cursor !== null && !Number.isInteger(result.next_cursor)) || typeof result.has_more !== 'boolean') {
    throw new Error('Invalid conversation response.');
  }
  return { ...result, events: result.events.map(parseEvent) };
}

export async function askDashboard(token: string, sessionId: string, question: string, signal?: AbortSignal) {
  const result = await request<DashboardAnswer>(
    `/dashboard/sessions/${encodeURIComponent(sessionId)}/ask`, token,
    { method: 'POST', body: JSON.stringify({ question: question.trim() }), signal },
  );
  if (!result || typeof result.request_id !== 'string' || result.session_id !== sessionId ||
      typeof result.answer !== 'string' || !result.answer.trim() || typeof result.capability !== 'string' ||
      typeof result.uncertainty !== 'string' || !Number.isFinite(result.processing_ms)) throw new Error('Invalid dashboard answer.');
  return result;
}
