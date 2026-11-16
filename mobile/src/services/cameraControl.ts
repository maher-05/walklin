import type { MediaStream } from 'react-native-webrtc';

/** Keep the same video track and publisher; native constraints select the lens. */
export async function switchCamera(stream: MediaStream): Promise<void> {
  const track = stream.getVideoTracks()[0];
  if (!track || track.remote || track.readyState !== 'live') throw new Error('Camera unavailable');
  const constraints = { ...track.getConstraints(), facingMode: track.getSettings().facingMode === 'user' ? 'environment' : 'user' };
  delete constraints.deviceId;
  await track.applyConstraints(constraints);
}
