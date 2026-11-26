import { resolveApiBaseUrl } from './apiConfig';
import { File } from 'expo-file-system';

export type PairedDevice = {
  access_token: string;
  token_type: string;
  expires_in_seconds: number;
  device_id: string;
};

export type WalklinSession = {
  session_id: string;
  device_id: string;
  language: string;
  source_type: string;
  status: 'active' | 'ended';
  started_at: string;
  ended_at: string | null;
};

export type WebRTCAnswer = {
  sdp: string;
  type: 'answer';
  viewer_id?: string;
};

export type TranscriptionResponse = {
  request_id: string;
  session_id: string;
  text: string;
  language: 'en' | 'fr' | string;
  model: string;
  processing_ms: number;
  status: string;
};

export type VisualQuestionResponse = {
  request_id: string;
  session_id: string;
  source_frame_captured_at: string;
  answer: string;
  language: string;
  provider: string;
  model: string;
  processing_ms: number;
  limitation: string | null;
  cloud_used: boolean;
  fallback_used?: boolean;
  fallback_reason?: string | null;
  detections?: Detection[];
  ocr_text?: string | null;
  uncertainty?: string;
};

export type OCRResponse = {
  request_id: string;
  session_id: string;
  source_frame_captured_at: string;
  text: string;
  language: string;
  processing_ms: number;
  status: string;
};

export type Detection = {
  label: string;
  confidence: number;
  bbox_xyxy: number[];
};

export type ObjectsResponse = {
  request_id: string;
  session_id: string;
  source_frame_captured_at: string;
  model: string;
  image_width: number;
  image_height: number;
  detections: Detection[];
  processing_ms: number;
};

export type GroundedQuestionResponse = {
  request_id: string;
  session_id: string;
  source_frame_captured_at: string;
  answer: string;
  language: string;
  capability: string;
  uncertainty: string;
  detections: Detection[];
  ocr_text: string | null;
  processing_ms: number;
};

export type MultimediaRetrievalStatus = 'confirmed' | 'uncertain' | 'no_evidence';

export type MultimediaCandidate = {
  frame_id: string;
  session_id: string;
  captured_at: string;
  semantic_similarity: number | null;
  ocr_texts: string[];
  object_labels: string[];
  ocr_match: boolean;
  object_match: boolean;
  combined_score: number;
  status: MultimediaRetrievalStatus;
  verified: boolean;
  supporting_ocr_texts: string[];
  supporting_object_labels: string[];
  ocr_evidence: { text?: string; confidence?: number | null }[];
  yolo_evidence: { label?: string; confidence?: number | null }[];
  explanation: string;
};

export type MultimediaSearchResponse = {
  results: MultimediaCandidate[];
  status: MultimediaRetrievalStatus;
  explanation: string;
};

// Resolve lazily so a missing setting is shown as an actionable request error.
export function getApiBaseUrl(): string {
  return resolveApiBaseUrl(process.env.EXPO_PUBLIC_API_BASE_URL);
}

const REQUEST_TIMEOUT_MS = 20000;
const WEBRTC_TIMEOUT_MS = 35000;

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, code?: string) {
    super(`Application Backend request failed (HTTP ${status}).`);
    this.status = status;
    this.code = code;
  }
}

const aiDetails = new Map([
  ['Session has ended', 'session_ended'],
  ...['OCR', 'object detection', 'perception', 'visual question', 'transcription'].map(operation =>
    [`Session ended while ${operation} was processing`, 'session_ended'] as const),
  ['No sampled camera frame is available', 'no_frame'],
  ['The latest camera frame is stale', 'stale_frame'],
  ['Explicit cloud consent is required for Gemini visual inference', 'cloud_consent'],
  ['Visual provider authentication failed', 'provider_unavailable'],
  ['Configured visual model is unavailable', 'provider_unavailable'],
]);

const pairingDetails = new Map([
  ['Pairing code expired. Restart the server to generate a new code.', 'pairing_code_expired'],
  ['Invalid pairing code.', 'pairing_code_invalid'],
]);

export class RequestTimeoutError extends Error {}

/** Client-side cancellation; this does not claim to cancel server processing. */
export class RequestCancelledError extends Error {
  constructor() { super('Request cancelled.'); this.name = 'RequestCancelledError'; }
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { expectedStatus?: number } = {},
  token?: string,
  timeoutMs = REQUEST_TIMEOUT_MS,
  send: (url: string, options: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'text'>> = fetch,
): Promise<T> {
  const controller = new AbortController();
  const { expectedStatus, ...fetchOptions } = options;
  const callerSignal = options.signal;
  const cancel = () => controller.abort();
  callerSignal?.addEventListener('abort', cancel, { once: true });
  if (callerSignal?.aborted) controller.abort();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    if (callerSignal?.aborted) throw new RequestCancelledError();
    const response = await send(`${getApiBaseUrl()}${path}`, {
      ...fetchOptions,
      signal: controller.signal,
      headers: {
        ...(typeof FormData !== 'undefined' && options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });

    const raw = await response.text();
    if (callerSignal?.aborted) throw new RequestCancelledError();
    if (controller.signal.aborted) throw new Error('Request timed out.');
    let data: unknown = null;
    if (raw) {
      try {
        data = JSON.parse(raw) as unknown;
      } catch {
        data = raw;
      }
    }

    if (!response.ok) {
      // Validation bodies may echo submitted credentials. Never surface them.
      const detail = (data as { detail?: unknown } | null)?.detail;
      const code = (detail as { code?: unknown } | null)?.code;
      const details = path === '/pairing/exchange' ? pairingDetails : aiDetails;
      throw new ApiError(response.status, typeof detail === 'string' ? details.get(detail) :
        typeof code === 'string' && /^[a-z_]{1,80}$/.test(code) ? code : undefined);
    }

    if (expectedStatus !== undefined && response.status !== expectedStatus) throw new Error('Unexpected backend response status.');
    return data as T;
  } catch (error) {
    if (callerSignal?.aborted) throw new RequestCancelledError();
    if (controller.signal.aborted) {
      throw new RequestTimeoutError(`Walklin backend did not respond within ${Math.round(timeoutMs / 1000)} seconds.`);
    }
    if (error instanceof TypeError) {
      throw new Error('Cannot reach the Application Backend. Check configuration, Wi-Fi, server and firewall.');
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    callerSignal?.removeEventListener('abort', cancel);
  }
}

function audioUploadDescriptor(uri: string): { name: string; type: string } {
  const lower = uri.split('?')[0].toLowerCase();
  if (lower.endsWith('.webm')) return { name: 'walklin-recording.webm', type: 'audio/webm' };
  if (lower.endsWith('.ogg') || lower.endsWith('.oga')) return { name: 'walklin-recording.ogg', type: 'audio/ogg' };
  // expo-audio's native high-quality preset records MPEG-4/AAC in an m4a file.
  return { name: 'walklin-recording.m4a', type: 'audio/mp4' };
}

export async function transcribeAudio(
  sessionId: string,
  token: string,
  uri: string,
  signal?: AbortSignal
): Promise<TranscriptionResponse> {
  if (!uri) throw new Error('No recording is available to transcribe.');
  const descriptor = audioUploadDescriptor(uri);
  const audioFile = new File(uri);
  if (!audioFile.exists || audioFile.size <= 0) {
    throw new Error('The recording file is missing or empty. Record it again before transcribing.');
  }
  const expectedExtension = descriptor.name.slice(descriptor.name.lastIndexOf('.')).toLowerCase();
  if (!audioFile.name.toLowerCase().endsWith(expectedExtension)) {
    throw new Error(`The recording container is not supported. Expected ${expectedExtension}.`);
  }
  const form = new FormData();
  // Expo's native fetch accepts the SDK File/Blob object. Do not use the
  // legacy React Native { uri, name, type } pseudo-part here.
  form.append('audio', audioFile, descriptor.name);
  const result = await apiRequest<TranscriptionResponse>(
    `/sessions/${encodeURIComponent(sessionId)}/transcribe`,
    { method: 'POST', body: form, signal },
    token,
    135000
  );
  if (typeof result?.text !== 'string' || typeof result.language !== 'string') {
    throw new Error('The backend returned an invalid transcription response.');
  }
  return result;
}

export async function askVisualQuestion(
  sessionId: string,
  token: string,
  question: string,
  cloudConsent: boolean,
  signal?: AbortSignal
): Promise<VisualQuestionResponse> {
  const trimmed = question.trim();
  if (!trimmed) throw new Error('Enter a question before asking Walklin.');
  const result = await apiRequest<VisualQuestionResponse>(
    `/sessions/${encodeURIComponent(sessionId)}/visual-questions`,
    { method: 'POST', body: JSON.stringify({ question: trimmed, cloud_consent: cloudConsent }), signal },
    token,
    90000
  );
  if (typeof result?.answer !== 'string' || !result.answer.trim()) {
    throw new Error('The visual provider returned no answer.');
  }
  return result;
}

export async function runOcr(
  sessionId: string,
  token: string,
  signal?: AbortSignal,
): Promise<OCRResponse> {
  return apiRequest<OCRResponse>(
    `/sessions/${encodeURIComponent(sessionId)}/ocr`,
    { method: 'POST', signal },
    token,
    30000,
  );
}

export async function detectObjects(
  sessionId: string,
  token: string,
  signal?: AbortSignal,
): Promise<ObjectsResponse> {
  return apiRequest<ObjectsResponse>(
    `/sessions/${encodeURIComponent(sessionId)}/objects`,
    { method: 'POST', signal },
    token,
    30000,
  );
}

export async function askGroundedQuestion(
  sessionId: string,
  token: string,
  question: string,
  signal?: AbortSignal,
): Promise<GroundedQuestionResponse> {
  const trimmed = question.trim();
  if (!trimmed) throw new Error('Enter a question before asking Walklin.');
  return apiRequest<GroundedQuestionResponse>(
    `/sessions/${encodeURIComponent(sessionId)}/questions`,
    { method: 'POST', body: JSON.stringify({ question: trimmed }), signal },
    token,
    30000,
  );
}

export async function searchMultimediaMemory(
  sessionId: string,
  token: string,
  queryText: string,
  signal?: AbortSignal,
): Promise<MultimediaSearchResponse> {
  const query = queryText.trim();
  if (!query) throw new Error('Enter something to search in Walklin memory.');
  const result = await apiRequest<MultimediaSearchResponse>(
    '/multimedia/search',
    {
      method: 'POST',
      body: JSON.stringify({ query_text: query, session_id: sessionId, limit: 5 }),
      signal,
    },
    token,
    30000,
  );
  if (!result || !Array.isArray(result.results) || !['confirmed', 'uncertain', 'no_evidence'].includes(result.status)) {
    throw new Error('The backend returned an invalid memory-search response.');
  }
  return result;
}

export async function checkBackend(signal?: AbortSignal): Promise<{
  service: string;
  status: string;
  version: string;
}> {
  return apiRequest('/health', { signal });
}

export async function pairMobile(pairingCode: string): Promise<PairedDevice> {
  if (!/^\d{6}$/.test(pairingCode)) {
    throw new Error('Pairing code must contain exactly six digits.');
  }

  const device = await apiRequest<PairedDevice>('/pairing/exchange', {
    method: 'POST',
    body: JSON.stringify({
      pairing_code: pairingCode,
      device_name: 'Walklin Android Phone',
      client_type: 'mobile',
    }),
  });

  if (!device?.access_token || !device?.device_id) {
    throw new Error('The backend returned an invalid pairing response.');
  }
  return device;
}

export async function createSession(
  device: PairedDevice,
  language: 'en' | 'fr'
): Promise<WalklinSession> {
  const session = await apiRequest<WalklinSession>(
    '/sessions',
    {
      method: 'POST',
      body: JSON.stringify({
        device_id: device.device_id,
        language,
        source_type: 'phone',
      }),
    },
    device.access_token
  );

  if (!session?.session_id) {
    throw new Error('The backend did not return a session ID.');
  }
  return session;
}

export async function endSession(
  sessionId: string,
  token: string
): Promise<WalklinSession> {
  return apiRequest<WalklinSession>(
    `/sessions/${encodeURIComponent(sessionId)}/end`,
    { method: 'POST' },
    token
  );
}

export async function sendWebRTCOffer(
  sessionId: string,
  token: string,
  sdp: string
): Promise<WebRTCAnswer> {
  const answer = await apiRequest<WebRTCAnswer>(
    '/webrtc/offer',
    {
      method: 'POST',
      body: JSON.stringify({
        session_id: sessionId,
        role: 'publisher',
        sdp,
        type: 'offer',
      }),
    },
    token,
    WEBRTC_TIMEOUT_MS
  );

  if (answer?.type !== 'answer' || !answer.sdp) {
    throw new Error('The backend returned an invalid WebRTC SDP answer.');
  }
  return answer;
}
