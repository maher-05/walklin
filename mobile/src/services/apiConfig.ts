/** Expo substitutes this public value at bundle time. Never put secrets here. */
export function resolveApiBaseUrl(value: string | undefined): string {
  if (!value?.trim()) throw new Error('Set EXPO_PUBLIC_API_BASE_URL to the Application Backend URL ending in /api/v1.');
  const url = new URL(value.trim());
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error('Application Backend URL must be HTTP(S), without credentials, query or fragment.');
  }
  const normalized = url.toString().replace(/\/+$/, '');
  if (!normalized.endsWith('/api/v1')) throw new Error('Application Backend URL must end in /api/v1.');
  return normalized;
}
