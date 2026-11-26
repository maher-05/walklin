export type ApiConfigurationIssue = 'missing' | 'absolute' | 'privateLan' | 'components' | 'path';

export class ApiConfigurationError extends Error {
  readonly name = 'ApiConfigurationError';
  readonly issue: ApiConfigurationIssue;
  constructor(issue: ApiConfigurationIssue) {
    super('Enter a valid backend URL in Settings. Use HTTPS or private LAN IPv4 HTTP and a path ending in /api/v1.');
    this.issue = issue;
  }
}

export function isPrivateLanIpv4(hostname: string): boolean {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(hostname);
  if (!match) return false;
  const octets = match.slice(1).map(Number);
  if (octets.some(value => value > 255) || octets.join('.') !== hostname) return false;
  const [first, second] = octets;
  return first === 10 || (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
}

export function resolveApiBaseUrl(value: string | undefined): string {
  const input = value?.trim();
  if (!input) throw new ApiConfigurationError('missing');
  const authority = /^https?:\/\/([^/]+)/i.exec(input)?.[1];
  if (!authority || /[\s\\\x00-\x1f\x7f]/.test(input)) throw new ApiConfigurationError('absolute');
  if (/[?#]/.test(input) || authority.includes('@')) throw new ApiConfigurationError('components');
  let url: URL;
  try { url = new URL(input); }
  catch { throw new ApiConfigurationError('absolute'); }
  if (url.username || url.password || url.search || url.hash) throw new ApiConfigurationError('components');
  if (url.protocol === 'http:' &&
      (!isPrivateLanIpv4(url.hostname) || authority.split(':')[0] !== url.hostname)) {
    throw new ApiConfigurationError('privateLan');
  }
  if (['localhost', '127.0.0.1', '[::1]', '0.0.0.0'].includes(url.hostname)) {
    throw new ApiConfigurationError('absolute');
  }
  const path = url.pathname.replace(/\/+$/, '');
  if (!path.endsWith('/api/v1')) throw new ApiConfigurationError('path');
  return url.origin + path;
}

function optionalUrl(value: string | null | undefined): string | null {
  try { return resolveApiBaseUrl(value ?? undefined); }
  catch { return null; }
}

type Storage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};
const storageKey = 'walklin.backendUrl';

export class BackendSwitchBlockedError extends Error {}

export function createBackendConnection(defaultUrl?: string) {
  let url: string | null = null;
  let token: string | null = null;
  let lifetime = new AbortController();
  let initialized: Promise<void> | undefined;
  let switching = false;
  let sensitiveRequests = 0;
  let snapshot: { ready: boolean; url: string | null; switching: boolean; busy: boolean } = {
    ready: false, url: null, switching: false, busy: false,
  };
  const listeners = new Set<() => void>();
  function publish() {
    snapshot = { ready: snapshot.ready, url, switching, busy: sensitiveRequests > 0 };
    listeners.forEach(listener => listener());
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    initialize(storage: Storage) {
      initialized ??= (async () => {
        const saved = await storage.getItem(storageKey).catch(() => null);
        url = optionalUrl(saved) ?? optionalUrl(defaultUrl);
        snapshot = { ...snapshot, ready: true };
        publish();
      })();
      return initialized;
    },
    getUrl() {
      if (url === null) throw new ApiConfigurationError('missing');
      return url;
    },
    isSwitching: () => switching,
    authorize(nextToken: string, owner: AbortSignal) {
      if (owner !== lifetime.signal || owner.aborted || switching) return false;
      token = nextToken;
      return true;
    },
    clearAuthorization() { token = null; },
    beginRequest(bearer: string | undefined, sensitive: boolean) {
      if (switching) throw new BackendSwitchBlockedError();
      if (bearer !== undefined && bearer !== token) throw new Error('Pair this phone with the configured backend.');
      if (sensitive) {
        sensitiveRequests += 1;
        if (sensitiveRequests === 1) publish();
      }
      return {
        signal: lifetime.signal,
        finish() {
          if (sensitive && --sensitiveRequests === 0) publish();
        },
      };
    },
    getSignal: () => lifetime.signal,
    async save(value: string, storage: Storage, canSwitch: () => boolean, reset: () => void) {
      const next = resolveApiBaseUrl(value);
      if (!snapshot.ready || switching || sensitiveRequests || !canSwitch()) throw new BackendSwitchBlockedError();
      switching = true;
      publish();
      try {
        await storage.setItem(storageKey, next);
        if (next === url) return;
        lifetime.abort();
        lifetime = new AbortController();
        token = null;
        reset();
        url = next;
      } finally {
        switching = false;
        publish();
      }
    },
  };
}

export const backendConnection = createBackendConnection(process.env.EXPO_PUBLIC_API_BASE_URL);
