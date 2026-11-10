export function resolveApiBaseUrl(value?: string): string {
  if (!value?.trim()) return '/api/v1';
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Application Backend URL.');
  }
  const result = url.toString().replace(/\/+$/, '');
  if (!result.endsWith('/api/v1')) throw new Error('Application Backend URL must end in /api/v1.');
  return result;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number) {
    super(`Application Backend HTTP ${status}`);
    this.status = status;
  }
}

export async function request<T>(path: string, token: string, options: RequestInit = {}): Promise<T> {
  const timeout = AbortSignal.timeout(35000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(`${resolveApiBaseUrl(import.meta.env?.VITE_API_BASE_URL)}${path}`, {
    ...options, signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  // Do not include server bodies: validation errors can echo credentials.
  if (!response.ok) throw new ApiError(response.status);
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export function errorFeedback(error: unknown, french: boolean): string {
  if (error instanceof ApiError) {
    const messages: Record<number, [string, string]> = {
      401: ['Invalid or expired credentials. Pair again.', 'Identifiants invalides ou expirés. Recommencez l’appairage.'],
      403: ['Access denied. Use a dashboard token.', 'Accès refusé. Utilisez un jeton dashboard.'],
      404: ['Session not found.', 'Session introuvable.'],
      409: ['Session ended or phone publisher not ready. Start streaming on the phone first.', 'Session terminée ou diffusion indisponible. Démarrez la diffusion sur le téléphone.'],
      422: ['Invalid request. Check the session ID and pairing code.', 'Requête invalide. Vérifiez l’ID de session et le code.'],
      429: ['Too many requests or viewers. Disconnect unused viewers and retry later.', 'Trop de requêtes ou de spectateurs. Déconnectez les autres spectateurs et réessayez.'],
    };
    const message = messages[error.status];
    if (message) return message[french ? 1 : 0];
  }
  return french ? 'Connexion impossible. Vérifiez le serveur, la configuration, le réseau et CORS, puis réessayez.' : 'Unable to connect. Check the server, configuration, network and CORS, then retry.';
}
