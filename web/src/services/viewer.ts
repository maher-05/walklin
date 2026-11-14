import { ApiError, request } from './api.ts';

type Answer = { type: 'answer'; sdp: string; viewer_id?: string };
type ViewerOptions = {
  sessionId: string;
  token: string;
  onStream: (stream: MediaStream) => void;
  onState: (state: RTCPeerConnectionState) => void;
  peerFactory?: () => RTCPeerConnection;
  api?: typeof request;
};

/** One owner for peer, listeners, non-trickle negotiation and server viewer. */
export function createViewer(options: ViewerOptions) {
  const api = options.api ?? request;
  const controller = new AbortController();
  let peer: RTCPeerConnection | undefined;
  let viewerId: string | undefined;
  let closed = false;
  let started = false;
  let removeIceListener: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disconnectTimer: ReturnType<typeof setTimeout> | undefined;
  const releaseViewer = (id: string) => api(
    `/webrtc/sessions/${encodeURIComponent(options.sessionId)}/viewers/${encodeURIComponent(id)}`,
    options.token, { method: 'DELETE', keepalive: true },
  ).catch(() => { /* Peer is closed locally; server cleanup can fail offline. */ });

  function close() {
    if (closed) return;
    closed = true;
    controller.abort();
    removeIceListener?.();
    clearTimeout(timer);
    clearTimeout(disconnectTimer);
    if (peer) {
      peer.ontrack = null;
      peer.onconnectionstatechange = null;
      peer.getReceivers().forEach(({ track }) => {
        if (track) { track.onended = null; track.stop(); }
      });
      peer.close();
    }
    if (viewerId) void releaseViewer(viewerId);
  }

  async function start() {
    if (started || closed) return;
    started = true;
    try {
      options.onState('connecting');
      const session = await api<{ status: string }>(`/sessions/${encodeURIComponent(options.sessionId)}`, options.token, { signal: controller.signal });
      if (closed) return;
      if (session.status !== 'active') throw new ApiError(409);
      peer = (options.peerFactory ?? (() => new RTCPeerConnection({ iceServers: [] })))();
      const currentPeer = peer;
      peer.addTransceiver('video', { direction: 'recvonly' });
      peer.ontrack = event => {
        if (closed) return;
        event.track.onended = () => {
          if (!closed) { options.onState('closed'); close(); }
        };
        options.onStream(event.streams[0] ?? new MediaStream([event.track]));
      };
      peer.onconnectionstatechange = () => {
        if (closed) return;
        const state = currentPeer.connectionState;
        options.onState(state);
        clearTimeout(disconnectTimer);
        if (state === 'connected') clearTimeout(timer);
        if (state === 'disconnected') disconnectTimer = setTimeout(() => {
          if (!closed) { options.onState('failed'); close(); }
        }, 10000);
        if (state === 'failed' || state === 'closed') close();
      };
      timer = setTimeout(() => {
        if (!closed) { options.onState('failed'); close(); }
      }, 60000);
      await peer.setLocalDescription(await peer.createOffer());
      if (closed) return;
      if (peer.iceGatheringState !== 'complete') await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error) => {
          clearTimeout(iceTimer);
          currentPeer.removeEventListener('icegatheringstatechange', changed);
          controller.signal.removeEventListener('abort', aborted);
          removeIceListener = undefined;
          if (error) reject(error); else resolve();
        };
        const changed = () => { if (currentPeer.iceGatheringState === 'complete') finish(); };
        const aborted = () => finish(new Error('Viewer cancelled.'));
        const iceTimer = setTimeout(() => finish(new Error('ICE gathering timed out.')), 20000);
        removeIceListener = aborted;
        currentPeer.addEventListener('icegatheringstatechange', changed);
        controller.signal.addEventListener('abort', aborted, { once: true });
        if (closed) aborted(); else changed();
      });
      if (closed) return;
      const sdp = peer.localDescription?.sdp;
      if (!sdp) throw new Error('Missing SDP offer.');
      const answer = await api<Answer>('/webrtc/offer', options.token, {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ session_id: options.sessionId, role: 'viewer', type: 'offer', sdp }),
      });
      viewerId = answer?.viewer_id;
      if (closed) { if (viewerId) void releaseViewer(viewerId); return; }
      if (answer?.type !== 'answer' || typeof answer.sdp !== 'string' || !answer.sdp) throw new Error('Invalid WebRTC answer.');
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
    } catch (error) {
      close();
      throw error;
    }
  }
  async function statistics(): Promise<Record<string, number>> {
    if (closed || !peer) return {};
    const report = await peer.getStats();
    const result: Record<string, number> = {};
    report.forEach(item => {
      if (item.type !== 'inbound-rtp' || item.kind !== 'video') return;
      for (const key of ['bytesReceived', 'framesDecoded', 'packetsLost', 'jitter']) {
        if (typeof item[key] === 'number' && Number.isFinite(item[key])) result[key] = item[key];
      }
    });
    return result;
  }
  return { start, close, statistics };
}
