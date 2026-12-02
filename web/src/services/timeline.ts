import { ApiError, request, resolveApiBaseUrl } from './api.ts';

export type TimelineFrame = {
  frame_id: string;
  captured_at: string;
  width: number | null;
  height: number | null;
  ocr_texts: string[];
  object_labels: string[];
};

export async function getTimeline(token: string, sessionId: string, signal?: AbortSignal, limit = 24): Promise<TimelineFrame[]> {
  const page = await request<{ session_id: string; frames: TimelineFrame[] }>(
    `/multimedia/sessions/${encodeURIComponent(sessionId)}/timeline?limit=${limit}`, token, { signal });
  if (!page || !Array.isArray(page.frames)) throw new Error('Invalid timeline response.');
  return page.frames.filter(frame => typeof frame.frame_id === 'string' && typeof frame.captured_at === 'string');
}

/** Thumbnails need the bearer token, so they are fetched and shown as object URLs. */
export async function getThumbnailUrl(token: string, sessionId: string, frameId: string, signal?: AbortSignal): Promise<string> {
  const base = resolveApiBaseUrl(import.meta.env?.VITE_API_BASE_URL, import.meta.env?.PROD);
  const response = await fetch(`${base}/multimedia/sessions/${encodeURIComponent(sessionId)}/frames/${encodeURIComponent(frameId)}/thumbnail`, {
    signal, headers: { Authorization: `Bearer ${token}` },
  });
  if (!response.ok) throw new ApiError(response.status);
  return URL.createObjectURL(await response.blob());
}
