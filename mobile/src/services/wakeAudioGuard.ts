// One screen owns the foreground proof of concept. Existing audio entry points
// wait here before playing sound or acquiring another microphone.
const guards = new Set<() => Promise<boolean>>();

export function registerWakeAudioGuard(guard: () => Promise<boolean>) {
  guards.add(guard);
  return () => { guards.delete(guard); };
}

export async function releaseWakeAudio(): Promise<boolean> {
  const results = await Promise.all([...guards].map(guard => guard()));
  return results.every(Boolean);
}
