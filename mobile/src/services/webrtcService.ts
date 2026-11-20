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

/** Install development-only transport diagnostics; never logs SDP or media. */
export function installPublisherDiagnostics(
  peerConnection: RTCPeerConnection,
  stream: MediaStream,
): () => void {
  if (!__DEV__) return () => {};
  const report = (event: string) => {
    console.info(`[Walklin WebRTC] ${event}`, {
      connection: peerConnection.connectionState,
      ice: peerConnection.iceConnectionState,
      gathering: peerConnection.iceGatheringState,
    });
  };
  const onConnection = () => report('publisher connection state');
  const onIce = () => report('publisher ICE state');
  const onCandidate = (event: { candidate?: { sdpMid?: string | null; sdpMLineIndex?: number | null } | null }) => {
    console.info('[Walklin WebRTC] publisher ICE candidate', {
      hasCandidate: Boolean(event.candidate),
      sdpMid: event.candidate?.sdpMid ?? null,
      sdpMLineIndex: event.candidate?.sdpMLineIndex ?? null,
    });
  };
  peerConnection.addEventListener('connectionstatechange', onConnection);
  peerConnection.addEventListener('iceconnectionstatechange', onIce);
  peerConnection.addEventListener('icecandidate', onCandidate);
  const tracks = stream.getVideoTracks();
  const getRecord = (value: unknown): Record<string, unknown> | null => (
    value !== null && typeof value === 'object' ? value as Record<string, unknown> : null
  );
  const statsValues = (value: unknown): Iterable<unknown> => {
    if (value instanceof Map) return value.values();
    const record = getRecord(value);
    if (record && typeof record.values === 'function') {
      return (record.values as () => Iterable<unknown>)();
    }
    if (record && typeof record.forEach === 'function') {
      const values: unknown[] = [];
      (record.forEach as (callback: (entry: unknown) => void) => void)((entry) => values.push(entry));
      return values;
    }
    if (value !== null && typeof value === 'object' && Symbol.iterator in value) {
      return value as Iterable<unknown>;
    }
    return [value];
  };
  let previousCounters: Record<string, number> | null = null;
  const trackListeners = tracks.map((track) => {
    const onReady = () => console.info('[Walklin WebRTC] camera track ready', {
      enabled: track.enabled,
      readyState: track.readyState,
      muted: (track as unknown as { muted?: boolean }).muted,
    });
    track.addEventListener('unmute', onReady);
    track.addEventListener('mute', onReady);
    return { track, onReady };
  });
  const statsTimer = setInterval(() => {
    const peer = peerConnection as RTCPeerConnection & {
      getStats?: () => Promise<unknown>;
      getSenders?: () => { track?: MediaStreamTrack | null }[];
      getTransceivers?: () => { sender?: { track?: MediaStreamTrack | null }; direction?: string; currentDirection?: string | null }[];
    };
    const senders = peer.getSenders?.() ?? [];
    const transceivers = peer.getTransceivers?.() ?? [];
    const videoSenders = senders.filter((sender) => sender.track?.kind === 'video');
    const videoTransceivers = transceivers.filter((transceiver) => (
      transceiver.sender?.track?.kind === 'video'
    ));
    console.info('[Walklin WebRTC] publisher video transport', {
      videoTracks: tracks.length,
      senders: senders.length,
      videoSenders: videoSenders.map((sender) => ({ hasTrack: Boolean(sender.track) })),
      videoTransceivers: videoTransceivers.map((transceiver) => ({
        direction: transceiver.direction,
        currentDirection: transceiver.currentDirection ?? null,
      })),
    });
    const stats = peer.getStats;
    if (!stats) return;
    void stats.call(peerConnection).then((reports) => {
      const entries = [...statsValues(reports)].map(getRecord).filter((entry): entry is Record<string, unknown> => entry !== null);
      const types = [...new Set(entries.map((entry) => String(entry.type ?? 'unknown')))];
      const outbound = entries.find((entry) => (
        entry.type === 'outbound-rtp' && (entry.kind === 'video' || entry.mediaType === 'video')
      ));
      if (!outbound) {
        console.info('[Walklin WebRTC] no outbound video RTP report', { reportTypes: types });
        return;
      }
      const counters = ['packetsSent', 'bytesSent', 'framesEncoded', 'framesSent'];
      const current: Record<string, number> = {};
      const summary: Record<string, number | null> = {};
      const delta: Record<string, number | null> = {};
      counters.forEach((name) => {
        const value = outbound[name];
        const numeric = typeof value === 'number' ? value : null;
        summary[name] = numeric;
        current[name] = numeric ?? 0;
        delta[name] = numeric !== null && previousCounters?.[name] !== undefined
          ? numeric - previousCounters[name]
          : null;
      });
      previousCounters = current;
      console.info('[Walklin WebRTC] outbound video RTP', { ...summary, delta });
      if (typeof outbound.error === 'string' || typeof outbound.encoderImplementation === 'string') {
        console.warn('[Walklin WebRTC] outbound video encoder details', {
          error: outbound.error,
          encoder: outbound.encoderImplementation,
        });
      }
    }).catch((error: unknown) => {
      console.warn('[Walklin WebRTC] outbound RTP stats failed', {
        error: error instanceof Error ? error.name : 'UnknownError',
      });
    });
  }, 5000);
  report('publisher diagnostics installed');
  return () => {
    clearInterval(statsTimer);
    peerConnection.removeEventListener('connectionstatechange', onConnection);
    peerConnection.removeEventListener('iceconnectionstatechange', onIce);
    peerConnection.removeEventListener('icecandidate', onCandidate);
    trackListeners.forEach(({ track, onReady }) => {
      track.removeEventListener('unmute', onReady);
      track.removeEventListener('mute', onReady);
    });
  };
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
