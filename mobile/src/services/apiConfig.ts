/** Expo substitutes this public value at bundle time. Never put secrets here. */
export class ApiConfigurationError extends Error {
  readonly name = 'ApiConfigurationError';
}

export function resolveApiBaseUrl(value: string | undefined, requireHttps = false): string {
  if (!value?.trim()) throw new ApiConfigurationError('Set EXPO_PUBLIC_API_BASE_URL to the Application Backend URL ending in /api/v1.');
  let url: URL;
  try { url = new URL(value.trim()); }
  catch { throw new ApiConfigurationError('Application Backend URL must be absolute.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new ApiConfigurationError('Application Backend URL must be HTTP(S), without credentials, query or fragment.');
  }
  if (requireHttps && url.protocol !== 'https:') throw new ApiConfigurationError('Standalone builds require an HTTPS Application Backend.');
  if (requireHttps && ['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(url.hostname)) {
    throw new ApiConfigurationError('Standalone builds require a backend reachable from the phone.');
  }
  const normalized = url.toString().replace(/\/+$/, '');
  if (!normalized.endsWith('/api/v1')) throw new ApiConfigurationError('Application Backend URL must end in /api/v1.');
  return normalized;
}
