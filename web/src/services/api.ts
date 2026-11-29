export function resolveApiBaseUrl(value?: string, requireHttps = false): string {
  if (!value?.trim()) return '/api/v1';
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid Application Backend URL.');
  }
  if (requireHttps && url.protocol !== 'https:') throw new Error('The production Application Backend URL must use HTTPS.');
  const result = url.toString().replace(/\/+$/, '');
  if (!result.endsWith('/api/v1')) throw new Error('Application Backend URL must end in /api/v1.');
  return result;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, code?: string) {
    super(`Application Backend HTTP ${status}`);
    this.status = status;
    this.code = code;
  }
}

export async function request<T>(path: string, token: string, options: RequestInit & { expectedStatus?: number } = {}): Promise<T> {
  const { expectedStatus, ...fetchOptions } = options;
  const timeout = AbortSignal.timeout(35000);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const response = await fetch(`${resolveApiBaseUrl(import.meta.env?.VITE_API_BASE_URL, import.meta.env?.PROD)}${path}`, {
    ...fetchOptions, signal,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
  });
  // Do not include server bodies: validation errors can echo credentials.
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    const code = body?.detail?.code;
    throw new ApiError(response.status, typeof code === 'string' && /^[a-z_]{1,80}$/.test(code) ? code : undefined);
  }
  if (expectedStatus !== undefined && response.status !== expectedStatus) throw new Error('Unexpected backend response status.');
  return response.status === 204 ? undefined as T : response.json() as Promise<T>;
}

export function errorFeedback(error: unknown, french: boolean): string {
  if (error instanceof ApiError) {
    const messages: Record<number, [string, string]> = {
      400: ['Invalid or expired request.', 'Demande invalide ou expirée.'],
      503: ['Backend temporarily unavailable. Try again shortly.', 'Serveur temporairement indisponible. Réessayez bientôt.'],
      401: ['Invalid or expired credentials. Request access again.', 'Identifiants invalides ou expirés. Demandez à nouveau l’accès.'],
      403: ['Access denied. Use a dashboard token.', 'Accès refusé. Utilisez un jeton dashboard.'],
      404: ['Resource missing or no longer authorized.', 'Ressource absente ou autorisation retirée.'],
      409: ['Session ended or phone publisher not ready. Start streaming on the phone first.', 'Session terminée ou diffusion indisponible. Démarrez la diffusion sur le téléphone.'],
      422: ['Invalid request. Check the connection and try again.', 'Requête invalide. Vérifiez la connexion et réessayez.'],
      429: ['Too many requests or viewers. Disconnect unused viewers and retry later.', 'Trop de requêtes ou de spectateurs. Déconnectez les autres spectateurs et réessayez.'],
    };
    const message = messages[error.status];
    if (message) return message[french ? 1 : 0];
  }
  return french ? 'Connexion impossible. Vérifiez le serveur, la configuration, le réseau et CORS, puis réessayez.' : 'Unable to connect. Check the server, configuration, network and CORS, then retry.';
}
