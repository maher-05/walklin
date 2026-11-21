import { resolveApiBaseUrl } from './apiConfig';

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
