import {
  mediaDevices,
  RTCPeerConnection,
  RTCSessionDescription,
  type MediaStream,
} from 'react-native-webrtc';
import { sendWebRTCOffer } from './walklinApi';
export { switchCamera } from './cameraControl';

/** Capture the rear camera for publishing to Walklin. */
export async function captureCamera(): Promise<MediaStream> {
  try {
    return await mediaDevices.getUserMedia({
      audio: false,
      video: {
        facingMode: 'environment',
        width: 640,
        height: 480,
        frameRate: 15,
      },
    });
  } catch (error) {
    console.error('Walklin camera capture failed:', error);
    throw new Error('Unable to access the phone camera. Check camera permissions and close other apps using the camera.');
  }
}

/** Attach the captured camera tracks to a publisher peer connection. */
export async function createPublisherConnection(
  stream: MediaStream
): Promise<RTCPeerConnection> {
  // Same-LAN testing only. STUN/TURN may be needed across networks.
  const peerConnection = new RTCPeerConnection({ iceServers: [] });
  try {
    stream.getTracks().forEach((track) => {
      peerConnection.addTrack(track, stream);
    });
    return peerConnection;
  } catch (error) {
    peerConnection.close();
    throw error;
  }
}

/** Wait for all ICE candidates, because the backend uses non-trickle signaling. */
async function waitForIceGathering(
  peerConnection: RTCPeerConnection,
  timeoutMs = 15000
): Promise<void> {
  if (peerConnection.iceGatheringState === 'complete') return;

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let timeout: ReturnType<typeof setTimeout>;

    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      peerConnection.removeEventListener('icegatheringstatechange', onChange);
      peerConnection.removeEventListener('connectionstatechange', onConnectionChange);
      if (error) reject(error);
      else resolve();
    };

    const onChange = () => {
      if (peerConnection.iceGatheringState === 'complete') finish();
    };
    const onConnectionChange = () => {
      if (peerConnection.connectionState === 'closed' || peerConnection.connectionState === 'failed') {
        finish(new Error('Publisher connection closed during ICE gathering.'));
      }
    };

    peerConnection.addEventListener('icegatheringstatechange', onChange);
    peerConnection.addEventListener('connectionstatechange', onConnectionChange);
    timeout = setTimeout(
      () => finish(new Error('ICE gathering timed out. Check the phone network and try again.')),
      timeoutMs
    );
    onChange();
    onConnectionChange();
  });
}

/** Negotiate the publisher connection through Maher's FastAPI endpoint. */
export async function negotiatePublisher(
  peerConnection: RTCPeerConnection,
  sessionId: string,
  token: string
): Promise<void> {
  const offer = await peerConnection.createOffer();
  await peerConnection.setLocalDescription(offer);
  await waitForIceGathering(peerConnection);

  const sdp = peerConnection.localDescription?.sdp;
  if (!sdp) throw new Error('WebRTC did not produce an SDP offer.');

  const answer = await sendWebRTCOffer(sessionId, token, sdp);
  if (answer.type !== 'answer' || !answer.sdp) {
    throw new Error('The Walklin backend returned an invalid WebRTC answer.');
  }

  await peerConnection.setRemoteDescription(
    new RTCSessionDescription({ type: 'answer', sdp: answer.sdp })
  );
  // Applying the answer does not guarantee ICE connectivity or flowing video.
  console.log('Walklin publisher SDP negotiation completed.');
}
