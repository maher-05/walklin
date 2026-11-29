import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { backendConnection } from './apiConfig';

export type MemoryIdentity = { ownerId: string; secret: string };
const prefix = 'walklin.memory.';

function key(suffix: string) {
  return prefix + encodeURIComponent(backendConnection.getUrl()) + '.' + suffix;
}

export async function getOrRegisterMemoryIdentity(token: string, post: (body: {memory_secret:string;memory_owner_id?:string}) => Promise<{memory_owner_id: string}>): Promise<MemoryIdentity> {
  const ownerKey = key('owner');
  const secretKey = key('secret');
  let ownerId = await SecureStore.getItemAsync(ownerKey);
  let secret = await SecureStore.getItemAsync(secretKey);
  if (!secret) {
    secret = Array.from(await Crypto.getRandomBytesAsync(32), b => b.toString(16).padStart(2, '0')).join('');
    await SecureStore.setItemAsync(secretKey, secret);
  }
  const result = await post({ memory_secret: secret, ...(ownerId ? {memory_owner_id: ownerId} : {}) });
  if (!result?.memory_owner_id) throw new Error('Invalid memory identity response');
  if (ownerId && ownerId !== result.memory_owner_id) throw new Error('Memory owner identity changed');
  if (!ownerId) {
    ownerId = result.memory_owner_id;
    await SecureStore.setItemAsync(ownerKey, ownerId);
  }
  return {ownerId, secret};
}
