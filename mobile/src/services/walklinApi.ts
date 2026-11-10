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

// IMPORTANT: Use your laptop's current Wi-Fi IPv4 address, not localhost.
// Your phone and laptop must be able to communicate over the network.
export const API_BASE_URL = 'http://192.168.10.35:8000/api/v1';

const REQUEST_TIMEOUT_MS = 20000;
const WEBRTC_TIMEOUT_MS = 35000;

function getErrorMessage(body: unknown): string {
  if (typeof body === 'string') return body;
  if (body && typeof body === 'object') {
    const value = body as Record<string, unknown>;
    if (typeof value.detail === 'string') return value.detail;
    if (typeof value.message === 'string') return value.message;
    if (Array.isArray(value.detail)) return JSON.stringify(value.detail);
  }
  return 'The server rejected the request.';
}

async function apiRequest<T>(
  path: string,
  options: RequestInit = {},
  token?: string,
  timeoutMs = REQUEST_TIMEOUT_MS
): Promise<T> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      signal: controller.signal,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...options.headers,
      },
    });

    const raw = await response.text();
    let data: unknown = null;
    if (raw) {
      try {
        data = JSON.parse(raw) as unknown;
      } catch {
        data = raw;
      }
    }

    if (!response.ok) {
      throw new Error(`API error ${response.status}: ${getErrorMessage(data)}`);
    }

    return data as T;
  } catch (error) {
    if (controller.signal.aborted) {
      throw new Error(`Walklin backend did not respond within ${Math.round(timeoutMs / 1000)} seconds.`);
    }
    if (error instanceof TypeError) {
      throw new Error(`Cannot reach Walklin backend at ${API_BASE_URL}. Check the laptop IP, Wi-Fi, server, and firewall.`);
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}

export async function checkBackend(): Promise<{
  service: string;
  status: string;
  version: string;
}> {
  return apiRequest('/health');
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
