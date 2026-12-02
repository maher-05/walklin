import { backendConnection, resolveApiBaseUrl } from './apiConfig';
import { fetch as expoFetch } from 'expo/fetch';
import { File } from 'expo-file-system';

export type PairedDevice = {
  access_token: string;
  token_type: string;
  expires_in_seconds: number;
  device_id: string;
};
export type MemoryIdentity = { ownerId: string; secret: string };
export type MemorySettings = { image_retrieval_enabled: boolean };
export type MemoryResult = { frame_id: string; session_id: string; captured_at: string; semantic_similarity: number | null; ocr_texts: string[]; object_labels: string[]; supporting_ocr_texts: string[]; supporting_object_labels: string[]; status: 'confirmed' | 'uncertain' | 'no_evidence'; verified: boolean; explanation: string };
export type MemoryAnswer = { results: MemoryResult[]; status: 'confirmed' | 'uncertain' | 'no_evidence'; explanation: string; answer: string };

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

export type AskResponse = {
  request_id: string;
  session_id: string;
  question: string;
  answer: string;
  language: string;
  capability: 'object_detection' | 'ocr' | 'visual_question' | 'local_fallback' | 'unsupported' | 'history_search';
  provider: string;
  uncertainty: string;
  cloud_used: boolean;
  processing_ms: number;
  source_frame_captured_at: string | null;
  history_results?: MemoryResult[];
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

// Resolve lazily so a missing setting is shown as an actionable request error.
export function getApiBaseUrl(): string {
  return backendConnection.getUrl();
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

export function isInactiveSessionError(error: unknown): boolean {
  return error instanceof ApiError && (
    (error.status === 404 && error.code === 'session_not_found') ||
    ([404, 409, 410].includes(error.status) && error.code === 'session_ended')
  );
}

const aiDetails = new Map([
  ['Session not found', 'session_not_found'],
  ['Session not found.', 'session_not_found'],
  ['Session has ended', 'session_ended'],
  ...['OCR', 'object detection', 'perception', 'visual question', 'transcription'].map(operation =>
    [`Session ended while ${operation} was processing`, 'session_ended'] as const),
  ['No sampled camera frame is available', 'no_frame'],
  ['The latest camera frame is stale', 'stale_frame'],
  ['Explicit cloud consent is required for Gemini visual inference', 'cloud_consent'],
  ['Visual provider authentication failed', 'provider_unavailable'],
  ['Configured visual model is unavailable', 'provider_unavailable'],
  ['Image retrieval is disabled', 'retrieval_disabled'],
  ['Persistent memory storage is unavailable', 'memory_storage_unavailable'],
  ['OpenCLIP indexing is unavailable', 'openclip_unavailable'],
  ['No sampled camera frame is available', 'no_frame'],
  ['The latest camera frame is stale', 'stale_frame'],
  ['Session has ended', 'session_ended'],
]);

const pairingDetails = new Map([
  ['Pairing code expired. Restart the server to generate a new code.', 'pairing_code_expired'],
  ['Invalid pairing code.', 'pairing_code_invalid'],
]);

const authenticationDetails = new Map([
  ['Invalid or expired access token.', 'invalid_bearer'],
  ['Invalid persistent memory credentials', 'invalid_memory_identity'],
]);

export class RequestTimeoutError extends Error { }

/** Client-side cancellation; this does not claim to cancel server processing. */
export class RequestCancelledError extends Error {
  constructor() { super('Request cancelled.'); this.name = 'RequestCancelledError'; }
}

export function isMemoryAuthorizationError(error: unknown): boolean {
  return error instanceof ApiError && [
    'memory_headers_missing', 'invalid_memory_identity', 'retrieval_disabled',
    'memory_storage_unavailable', 'openclip_unavailable',
  ].includes(error.code ?? '');
}

export function isPhoneAuthorizationError(error: unknown): boolean {
  return error instanceof ApiError && error.status === 401 && error.code === 'invalid_bearer';
}

// Requests that belong to a question the user is asking. Proactive warnings
// stay silent while one is in flight and briefly after it ends, so a warning
// never talks over the user's own question or its answer.
const USER_QUESTION_PATH = /\/(ask|questions|visual-questions|transcribe|ocr|objects)$|^\/memory\/ask$/;
let userQuestionRequests = 0;
let lastUserQuestionEndedAt = 0;
export function userQuestionActive(quietMs = 0, now = Date.now()): boolean {
  return userQuestionRequests > 0 || now - lastUserQuestionEndedAt < quietMs;
}

export async function apiRequest<T>(
  path: string,
  options: RequestInit & { expectedStatus?: number } = {},
  token?: string,
  timeoutMs = REQUEST_TIMEOUT_MS,
  send: (url: string, options: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'text'>> = expoFetch,
): Promise<T> {
  if (!path.startsWith('/') || path.startsWith('//') || path.includes('\\')) throw new Error('Invalid backend request path.');
  const baseUrl = getApiBaseUrl();
  const request = backendConnection.beginRequest(token, path !== '/health' && path !== '/pairing/mobile/auto-enroll' && options.method !== undefined && options.method !== 'GET');
  const userQuestion = USER_QUESTION_PATH.test(path);
  if (userQuestion) userQuestionRequests += 1;
  try {
    return await requestBackend(baseUrl, path, options, token, timeoutMs, send, request.signal);
  } finally {
    request.finish();
    if (userQuestion) {
      userQuestionRequests -= 1;
      lastUserQuestionEndedAt = Date.now();
    }
  }
}

type SendRequest = (url: string, options: RequestInit) => Promise<Pick<Response, 'ok' | 'status' | 'text'>>;

async function requestBackend<T>(
  baseUrl: string,
  path: string,
  options: RequestInit & { expectedStatus?: number },
  token: string | undefined,
  timeoutMs: number,
  send: SendRequest,
  owner?: AbortSignal,
): Promise<T> {
  const controller = new AbortController();
  const { expectedStatus, ...fetchOptions } = options;
  const callerSignal = options.signal;
  const cancel = () => controller.abort();
  callerSignal?.addEventListener('abort', cancel, { once: true });
  owner?.addEventListener('abort', cancel, { once: true });
  const cancelled = () => callerSignal?.aborted || owner?.aborted;
  const timeout = setTimeout(cancel, timeoutMs);
  let rejectAborted: () => void = () => { };
  const aborted = new Promise<never>((_, reject) => {
    rejectAborted = () => reject(new RequestCancelledError());
    controller.signal.addEventListener('abort', rejectAborted, { once: true });
  });

  try {
    if (cancelled()) throw new RequestCancelledError();
    const { response, raw } = await Promise.race([(async () => {
      const response = await send(`${baseUrl}${path}`, {
        ...fetchOptions,
        credentials: 'omit',
        redirect: 'error',
        signal: controller.signal,
        headers: {
          ...(typeof FormData !== 'undefined' && options.body instanceof FormData ? {} : { 'Content-Type': 'application/json' }),
          ...options.headers,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
      });
      return { response, raw: await response.text() };
    })(), aborted]);
    if (cancelled()) throw new RequestCancelledError();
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
      const errorCode = typeof detail === 'string' ? details.get(detail) :
        typeof code === 'string' && /^[a-z_]{1,80}$/.test(code) ? code : undefined;
      const authCode = typeof detail === 'string' ? authenticationDetails.get(detail) : undefined;
      const askRouteMissing = response.status === 404 && /^\/sessions\/[^/]+\/ask$/.test(path) && !errorCode;
      throw new ApiError(response.status, askRouteMissing ? 'ask_unavailable' : errorCode ?? authCode);
    }

    if (expectedStatus !== undefined && response.status !== expectedStatus) throw new Error('Unexpected backend response status.');
    return data as T;
  } catch (error) {
    if (cancelled()) throw new RequestCancelledError();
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
    owner?.removeEventListener('abort', cancel);
    controller.signal.removeEventListener('abort', rejectAborted);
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

export async function askWalklin(
  sessionId: string,
  token: string,
  question: string,
  cloudConsent = false,
  signal?: AbortSignal,
  memoryIdentity?: MemoryIdentity,
  route: 'auto' | 'live' | 'history' = 'auto',
): Promise<AskResponse> {
  const trimmed = question.trim();
  if (!trimmed || Array.from(trimmed).length > 300) throw new Error('Enter a question of 1 to 300 characters.');
  const body: { question: string; cloud_consent: boolean; route?: 'auto' | 'live' | 'history' } = { question: trimmed, cloud_consent: cloudConsent };
  if (route !== 'auto') body.route = route;
  const result = await apiRequest<AskResponse>(
    `/sessions/${encodeURIComponent(sessionId)}/ask`,
    { method: 'POST', body: JSON.stringify(body), signal,
      headers: memoryIdentity ? {
        'X-Walklin-Memory-Id': memoryIdentity.ownerId,
        'X-Walklin-Memory-Secret': memoryIdentity.secret,
      } : undefined },
    token,
    70000,
  );
  const isHistory = result?.capability === 'history_search';
  const validTimestamp = result?.source_frame_captured_at === null ||
    (typeof result?.source_frame_captured_at === 'string' && Number.isFinite(Date.parse(result.source_frame_captured_at)));
  if (!result || result.session_id !== sessionId || typeof result.request_id !== 'string' ||
    result.question !== trimmed || typeof result.answer !== 'string' || !result.answer.trim() ||
    typeof result.language !== 'string' || typeof result.provider !== 'string' ||
    typeof result.uncertainty !== 'string' || typeof result.cloud_used !== 'boolean' ||
    !Number.isFinite(result.processing_ms) || !validTimestamp ||
    (!isHistory && result.source_frame_captured_at === null) ||
    !['object_detection', 'ocr', 'visual_question', 'local_fallback', 'unsupported', 'history_search'].includes(result.capability) ||
    (isHistory && result.history_results !== undefined && !Array.isArray(result.history_results))) {
    throw new Error('The Application Backend returned an invalid Ask Walklin response.');
  }
  return result;
}

type HealthResponse = { service: string; status: string; version: string };

function validateHealth(response: HealthResponse): HealthResponse {
  if (response?.service !== 'walklin-backend' || response.status !== 'ok' ||
    typeof response.version !== 'string' || !response.version.trim()) {
    throw new Error('Unexpected Walklin health response.');
  }
  return response;
}

export async function checkBackend(signal?: AbortSignal): Promise<HealthResponse> {
  return validateHealth(await apiRequest('/health', { signal }, undefined, 5000));
}

export async function testBackendConnection(value: string, signal?: AbortSignal): Promise<HealthResponse> {
  const url = resolveApiBaseUrl(value);
  return validateHealth(await requestBackend(url, '/health', { signal }, undefined, 5000, expoFetch));
}

export async function hasCameraFrame(sessionId: string, token: string, signal: AbortSignal): Promise<boolean> {
  const stats = await apiRequest<{ buffered_frames: number }>(
    `/webrtc/sessions/${encodeURIComponent(sessionId)}/stats`, { signal }, token, 4000,
  );
  return stats.buffered_frames > 0;
}

export async function autoEnrollMobile(signal?: AbortSignal): Promise<PairedDevice> {
  const owner = backendConnection.getSignal();
  const device = await apiRequest<PairedDevice>('/pairing/mobile/auto-enroll', {
    method: 'POST', expectedStatus: 201, signal,
    body: JSON.stringify({ device_name: 'Walklin Android Phone' }),
  }, undefined, 8000);
  if (!device || typeof device.access_token !== 'string' || !device.access_token ||
    typeof device.device_id !== 'string' || !device.device_id || device.token_type !== 'bearer' ||
    !Number.isFinite(device.expires_in_seconds) || device.expires_in_seconds <= 0) {
    throw new Error('Invalid mobile enrollment response.');
  }
  if (signal?.aborted || !backendConnection.authorize(device.access_token, owner)) throw new RequestCancelledError();
  return device;
}

export async function createSession(
  device: PairedDevice,
  language: 'en' | 'fr', identity?: MemoryIdentity
): Promise<WalklinSession> {
  const session = await apiRequest<WalklinSession>(
    '/sessions',
    {
      method: 'POST',
      headers: identity ? { 'X-Walklin-Memory-Id': identity.ownerId, 'X-Walklin-Memory-Secret': identity.secret } : undefined,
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

export async function registerMemoryIdentity(token: string, memory_secret: string, memory_owner_id?: string) {
  return apiRequest<{ memory_owner_id: string }>('/memory/identity', { method: 'POST', body: JSON.stringify({ memory_secret, memory_owner_id }) }, token);
}
export async function getMemorySettings(token: string, identity: MemoryIdentity) {
  return memoryRequest<MemorySettings>('/memory/settings', token, identity);
}
export async function setMemorySettings(token: string, identity: MemoryIdentity, enabled: boolean) {
  return memoryRequest<MemorySettings>('/memory/settings', token, identity, { method: 'PUT', body: JSON.stringify({ image_retrieval_enabled: enabled }) });
}
export async function askHistoricalMemory(token: string, identity: MemoryIdentity, query_text: string, language: 'en' | 'fr') {
  return memoryRequest<MemoryAnswer>('/memory/ask', token, identity, { method: 'POST', body: JSON.stringify({ query_text, language }) });
}
async function memoryRequest<T>(path: string, token: string, identity: MemoryIdentity, options: RequestInit = {}) {
  return apiRequest<T>(path, { ...options, headers: { ...options.headers, 'X-Walklin-Memory-Id': identity.ownerId, 'X-Walklin-Memory-Secret': identity.secret } }, token);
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
