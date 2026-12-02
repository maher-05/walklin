import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { backendConnection } from './apiConfig';

export type MemoryIdentity = {
  ownerId: string;
  secret: string;
};

type RegisterMemory = (body: {
  memory_secret: string;
  memory_owner_id?: string;
}) => Promise<{ memory_owner_id: string }>;

const prefix = 'walklin.memory.';

const pending = new Map<string, Promise<MemoryIdentity>>();

async function registerIdentity(
  backendUrl: string,
  post: RegisterMemory
): Promise<MemoryIdentity> {
  const hash = await Crypto.digestStringAsync(
    Crypto.CryptoDigestAlgorithm.SHA256,
    backendUrl
  );

  const ownerKey = `${prefix}${hash}.owner`;
  const secretKey = `${prefix}${hash}.secret`;

  let ownerId = await SecureStore.getItemAsync(ownerKey);
  let secret = await SecureStore.getItemAsync(secretKey);

  if (ownerId && !secret) {
    throw new Error('Stored memory credentials are incomplete');
  }

  if (!secret) {
    const bytes: Uint8Array = await Crypto.getRandomBytesAsync(32);

    secret = Array.from(
      bytes,
      b => b.toString(16).padStart(2, '0')
    ).join('');

    await SecureStore.setItemAsync(secretKey, secret);
  }

  if (backendConnection.getUrl() !== backendUrl) {
    throw new Error('Backend connection changed');
  }

  const result = await post({
    memory_secret: secret,
    ...(ownerId ? { memory_owner_id: ownerId } : {})
  });

  if (
    typeof result?.memory_owner_id !== 'string' ||
    !result.memory_owner_id.trim()
  ) {
    throw new Error('Invalid memory identity response');
  }

  if (ownerId && ownerId !== result.memory_owner_id) {
    throw new Error('Memory owner identity changed');
  }

  if (!ownerId) {
    ownerId = result.memory_owner_id;
    await SecureStore.setItemAsync(ownerKey, ownerId);
  }

  if (backendConnection.getUrl() !== backendUrl) {
    throw new Error('Backend connection changed');
  }

  return { ownerId, secret };
}

export async function getOrRegisterMemoryIdentity(
  token: string,
  post: RegisterMemory
): Promise<MemoryIdentity> {
  if (!token) {
    throw new Error('Mobile authentication required');
  }

  const backendUrl = backendConnection.getUrl();

  const existing = pending.get(backendUrl);

  if (existing) {
    return existing;
  }

  const operation = registerIdentity(backendUrl, post);

  pending.set(backendUrl, operation);

  try {
    return await operation;
  } finally {
    if (pending.get(backendUrl) === operation) {
      pending.delete(backendUrl);
    }
  }
}
