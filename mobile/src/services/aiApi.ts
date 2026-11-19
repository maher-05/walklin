import { apiRequest } from './walklinApi';

export type AiAction =
  | { kind: 'ocr' | 'objects' }
  | { kind: 'questions'; question: string }
  | { kind: 'visual-questions'; question: string; cloudConsent: boolean }
  | { kind: 'transcribe'; uri: string };

type Detection = { label: string; confidence: number };
export type AiResult =
  | { kind: 'objects'; detections: Detection[] }
  | { kind: 'ocr' | 'transcribe' | 'questions' | 'visual-questions'; text: string; language: string; cloudUsed?: boolean };

export function validQuestion(question: string) {
  const length = Array.from(question.trim()).length;
  return length > 0 && length <= 300;
}

export function recordingFile(uri: string) {
  if (!/^file:\/\//i.test(uri) || !/\.m4a$/i.test(uri)) return null;
  return { uri, name: 'recording.m4a', type: 'audio/mp4' };
}

export async function requestAi(sessionId: string, token: string, action: AiAction, signal: AbortSignal): Promise<AiResult> {
  let body: RequestInit['body'];
  let timeout = 25000;
  if (action.kind === 'questions' || action.kind === 'visual-questions') {
    if (!validQuestion(action.question)) throw new Error('Invalid question.');
    body = JSON.stringify({
      question: action.question.trim(),
      ...(action.kind === 'visual-questions' ? { cloud_consent: action.cloudConsent } : {}),
    });
    if (action.kind === 'visual-questions') timeout = 50000;
  }
  if (action.kind === 'transcribe') {
    const file = recordingFile(action.uri);
    if (!file) throw new Error('Unsupported recording format.');
    const form = new FormData();
    // React Native FormData accepts a native file descriptor and streams the file.
    form.append('audio', file as unknown as Blob);
    body = form;
    timeout = 60000;
  }
  const data = await apiRequest<Record<string, unknown>>(
    `/sessions/${encodeURIComponent(sessionId)}/${action.kind}`,
    { method: 'POST', body, signal }, token, timeout,
  );
  if (data?.session_id !== sessionId || typeof data.request_id !== 'string') throw new Error('Invalid AI response.');
  if (action.kind === 'objects') {
    if (!Array.isArray(data.detections) || !data.detections.every(isDetection)) throw new Error('Invalid detections.');
    return { kind: action.kind, detections: data.detections };
  }
  const text = action.kind === 'questions' || action.kind === 'visual-questions' ? data.answer : data.text;
  if (typeof text !== 'string' || typeof data.language !== 'string') throw new Error('Invalid AI response.');
  return { kind: action.kind, text, language: data.language, cloudUsed: data.cloud_used === true };
}

function isDetection(value: unknown): value is Detection {
  const item = value as Partial<Detection> | null;
  return typeof item?.label === 'string' && typeof item.confidence === 'number' &&
    item.confidence >= 0 && item.confidence <= 1;
}
