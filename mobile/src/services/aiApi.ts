import { fetch as expoFetch } from 'expo/fetch';
import { File } from 'expo-file-system';
import { ApiError, apiRequest, RequestCancelledError, RequestTimeoutError } from './walklinApi';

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

function transcriptionDiagnostic(stage: string, status?: number) {
  if (typeof __DEV__ !== 'undefined' && __DEV__) {
    console.info('[Walklin transcription]', stage, ...(status === undefined ? [] : [status]));
  }
}

export class RecordingUnavailableError extends Error {}

function openRecording(uri: string): File {
  try {
    const file = new File(uri);
    if (file.exists && file.size > 0) return file;
  } catch {
    // Native errors can contain the private recording path.
  }
  transcriptionDiagnostic('recording-missing-or-empty');
  throw new RecordingUnavailableError();
}

function transcriptionBody(uri: string): FormData {
  const descriptor = recordingFile(uri);
  if (!descriptor) throw new RecordingUnavailableError();
  const file = openRecording(descriptor.uri);
  if (file.size > 25 * 1024 * 1024) {
    transcriptionDiagnostic('recording-too-large');
    throw new ApiError(413);
  }
  const form = new FormData();
  // Expo fetch serializes file-backed parts through bytes().
  form.append('audio', {
    name: descriptor.name,
    type: descriptor.type,
    async bytes() {
      try {
        const bytes = await file.bytes();
        if (!bytes.length) throw new RecordingUnavailableError();
        transcriptionDiagnostic('recording-read');
        return bytes;
      } catch {
        transcriptionDiagnostic('recording-read-failed');
        throw new RecordingUnavailableError();
      }
    },
  } as unknown as Blob);
  return form;
}

async function sendTranscription(url: string, options: RequestInit) {
  transcriptionDiagnostic('preparing-upload');
  const response = await expoFetch(url, options);
  transcriptionDiagnostic('http-response', response.status);
  return response;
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
    // The backend can spend 45 seconds on Gemini, then 20 on local inference.
    if (action.kind === 'visual-questions') timeout = 70000;
  }
  if (action.kind === 'transcribe') {
    body = transcriptionBody(action.uri);
    timeout = 60000;
  }
  const data = await apiRequest<Record<string, unknown>>(
    `/sessions/${encodeURIComponent(sessionId)}/${action.kind}`,
    { method: 'POST', body, signal }, token, timeout,
    action.kind === 'transcribe' ? sendTranscription : undefined,
  ).catch(error => {
    if (action.kind === 'transcribe' && !(error instanceof ApiError || error instanceof RecordingUnavailableError)) {
      transcriptionDiagnostic(error instanceof RequestTimeoutError ? 'upload-timeout' :
        error instanceof RequestCancelledError ? 'upload-cancelled' : 'upload-or-response-read-failed');
    }
    throw error;
  });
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
