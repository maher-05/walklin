import { useCallback, useEffect, useRef, useState } from 'react';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;
type Message = { id: number; role: 'user' | 'assistant'; text: string; timestamp: number };
type LiveSessionPageProps = { t: Translation; language: 'en' | 'fr' };

// Set this to the address of the computer running Maher's FastAPI backend.
// The browser and the phone must both be able to reach that computer.
const API_BASE_URL = 'http://192.168.10.35:8000/api/v1';
const ICE_GATHER_TIMEOUT_MS = 20000;

async function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return;
  await new Promise<void>((resolve, reject) => {
    const timeout = window.setTimeout(() => {
      cleanup();
      reject(new Error('ICE gathering timed out. Check your network connection.'));
    }, ICE_GATHER_TIMEOUT_MS);
    const onChange = () => {
      if (peer.iceGatheringState === 'complete') {
        cleanup();
        resolve();
      }
    };
    const cleanup = () => {
      window.clearTimeout(timeout);
      peer.removeEventListener('icegatheringstatechange', onChange);
    };
    peer.addEventListener('icegatheringstatechange', onChange);
    onChange();
  });
}

export default function LiveSessionPage({ t, language }: LiveSessionPageProps) {
  const [sessionId, setSessionId] = useState('');
  const [dashboardToken, setDashboardToken] = useState('');
  const [connectionState, setConnectionState] = useState<'offline' | 'connecting' | 'connected'>('offline');
  const [errorMessage, setErrorMessage] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const peerRef = useRef<RTCPeerConnection | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const attemptRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);
  const nextId = useRef(0);

  const french = language === 'fr';
  const isConnected = connectionState === 'connected';
  const isConnecting = connectionState === 'connecting';

  const disconnect = useCallback(() => {
    attemptRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    peerRef.current?.close();
    peerRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    startedAtRef.current = null;
    setConnectionState('offline');
    setElapsedSeconds(0);
  }, []);

  useEffect(() => () => {
    attemptRef.current += 1;
    abortRef.current?.abort();
    peerRef.current?.close();
    peerRef.current = null;
  }, []);

  useEffect(() => {
    if (!isConnected) return;
    const timer = window.setInterval(() => {
      if (startedAtRef.current !== null) {
        setElapsedSeconds(Math.floor((Date.now() - startedAtRef.current) / 1000));
      }
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isConnected]);

  const connect = async () => {
    const id = sessionId.trim();
    const token = dashboardToken.trim();
    if (!id || !token) {
      setErrorMessage(french ? 'Saisissez un ID de session et un jeton du tableau de bord.' : 'Enter a session ID and dashboard access token.');
      return;
    }

    disconnect();
    const attempt = attemptRef.current;
    const controller = new AbortController();
    abortRef.current = controller;
    setErrorMessage('');
    setConnectionState('connecting');

    const peer = new RTCPeerConnection({ iceServers: [] });
    peerRef.current = peer;
    peer.addTransceiver('video', { direction: 'recvonly' });
    peer.ontrack = (event) => {
      if (attemptRef.current !== attempt) return;
      const stream = event.streams[0] ?? new MediaStream([event.track]);
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {
          // The video element is muted, but a browser can still block autoplay.
        });
      }
    };
    peer.onconnectionstatechange = () => {
      if (attemptRef.current !== attempt) return;
      if (peer.connectionState === 'connected') {
        startedAtRef.current = Date.now();
        setConnectionState('connected');
        setErrorMessage('');
      } else if (peer.connectionState === 'failed' || peer.connectionState === 'closed') {
        setErrorMessage(french ? 'Connexion vidéo interrompue.' : 'Video connection failed or closed.');
        disconnect();
      }
    };

    try {
      const offer = await peer.createOffer();
      await peer.setLocalDescription(offer);
      await waitForIceGathering(peer);
      if (attemptRef.current !== attempt) return;
      const sdp = peer.localDescription?.sdp;
      if (!sdp) throw new Error('The browser did not generate a WebRTC offer.');

      const response = await fetch(`${API_BASE_URL}/webrtc/offer`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ session_id: id, role: 'viewer', type: 'offer', sdp }),
        signal: controller.signal,
      });
      if (!response.ok) {
        const body = await response.text();
        throw new Error(`Backend error ${response.status}: ${body.slice(0, 350)}`);
      }
      const answer: unknown = await response.json();
      if (!answer || typeof answer !== 'object' || !('type' in answer) || !('sdp' in answer) || answer.type !== 'answer' || typeof answer.sdp !== 'string') {
        throw new Error('The backend returned an invalid WebRTC answer.');
      }
      if (attemptRef.current !== attempt) return;
      await peer.setRemoteDescription({ type: 'answer', sdp: answer.sdp });
      // Wait for peer.connectionState === 'connected' before claiming live video.
    } catch (error) {
      if (attemptRef.current !== attempt) return;
      setErrorMessage(error instanceof Error ? error.message : 'Unable to connect to the video stream.');
      disconnect();
    }
  };

  const formatDuration = (seconds: number) => [Math.floor(seconds / 3600), Math.floor((seconds % 3600) / 60), seconds % 60]
    .map((value) => String(value).padStart(2, '0')).join(':');
  const formatTimestamp = (timestamp: number) => new Intl.DateTimeFormat(french ? 'fr-FR' : 'en-US', {
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).format(new Date(timestamp));

  const clearConversation = () => {
    if (window.confirm(t.confirmClear)) setMessages([]);
  };

  return (
    <div className="live-page">
      <section className="content-card">
        <div className="live-heading">
          <div>
            <p className="eyebrow">LIVE MONITORING</p>
            <h3>{t.session}</h3>
            <p>{t.sessionDesc}</p>
          </div>
          <span className={`session-badge ${isConnected ? 'demo' : ''}`} role="status">
            {isConnected ? (french ? 'EN DIRECT' : 'LIVE') : isConnecting ? (french ? 'Connexion...' : 'Connecting...') : t.offline}
          </span>
        </div>

        <div className="session-timer">
          <span>{t.sessionDuration}</span>
          <strong aria-label={`${t.sessionDuration}: ${formatDuration(elapsedSeconds)}`}>{formatDuration(elapsedSeconds)}</strong>
        </div>

        <div className={`video-placeholder ${isConnected ? 'video-demo-active' : ''}`} style={{ position: 'relative', overflow: 'hidden' }}>
          <video
            ref={videoRef}
            autoPlay
            playsInline
            muted
            aria-label={french ? 'Vidéo en direct de la caméra du téléphone' : 'Live phone camera video'}
            style={{ display: isConnected ? 'block' : 'none', width: '100%', maxHeight: 440, objectFit: 'contain', background: '#000' }}
          />
          {!isConnected && (
            <div className="video-placeholder-content">
              <span className="video-icon" aria-hidden="true">◎</span>
              <h3>{isConnecting ? (french ? 'Connexion au flux...' : 'Connecting to stream...') : t.noVideo}</h3>
              <p>{isConnecting ? (french ? 'Négociation WebRTC en cours' : 'Negotiating WebRTC connection') : t.streamPending}</p>
            </div>
          )}
        </div>

        <div className="demo-controls" style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 18 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span>{french ? 'ID de session' : 'Session ID'}</span>
            <input value={sessionId} onChange={(e) => setSessionId(e.target.value)} disabled={isConnecting || isConnected}
              placeholder={french ? 'ID de session du téléphone' : 'Session ID from phone/backend'}
              autoComplete="off" style={{ padding: 12, borderRadius: 8, width: '100%', boxSizing: 'border-box' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span>{french ? 'Jeton du tableau de bord' : 'Dashboard access token'}</span>
            <input type="password" value={dashboardToken} onChange={(e) => setDashboardToken(e.target.value)} disabled={isConnecting || isConnected}
              placeholder={french ? 'Jeton du client dashboard' : 'Token issued to dashboard client'}
              autoComplete="off" style={{ padding: 12, borderRadius: 8, width: '100%', boxSizing: 'border-box' }} />
          </label>
          <button type="button" className="primary-button" onClick={isConnecting || isConnected ? disconnect : () => { void connect(); }}>
            {isConnecting ? (french ? 'Annuler' : 'Cancel') : isConnected ? (french ? 'Déconnecter' : 'Disconnect') : (french ? 'Voir la caméra en direct' : 'View Live Camera')}
          </button>
        </div>
        {errorMessage && <p role="alert" style={{ color: '#ff7777', overflowWrap: 'anywhere' }}>{errorMessage}</p>}
        <p className="muted-note">{french
          ? 'Démarrez la diffusion sur le téléphone. Utilisez un jeton du client dashboard, pas celui du téléphone. Les deux appareils doivent accéder au serveur.'
          : 'Start streaming on the phone first. Use a dashboard-client token, not the phone token. Both devices must reach the backend.'}</p>

        <section className="frame-timeline" aria-label={t.frameTimeline}>
          <div className="frame-timeline-heading">
            <div>
              <p className="eyebrow">{t.visualHistory}</p>
              <h3>{t.frameTimeline}</h3>
              <p>{t.frameTimelineDesc}</p>
            </div>
            <span className="frame-count">0 {t.frames}</span>
          </div>
          <div className="frame-timeline-empty">
            <span aria-hidden="true">▧</span>
            <p>{french ? 'La capture des images n’est pas encore connectée.' : 'Frame capture is not connected yet.'}</p>
          </div>
        </section>

        <div className="session-devices">
          <div className="device-info"><span>{t.camera}</span><strong>{isConnected ?(language === 'fr' ? 'Connecté' : 'Connected'): t.disconnected}</strong></div>
          <div className="device-info"><span>{t.microphone}</span><strong>{t.disconnected}</strong></div>
          <div className="device-info"><span>{t.assistant}</span><strong>{t.unavailable}</strong></div>
        </div>
        <div className="sr-only" role="status" aria-live="polite">
          {isConnected ? (french ? 'Vidéo connectée' : 'Video connected') : isConnecting ? (french ? 'Connexion en cours' : 'Connecting') : t.offline}
        </div>
      </section>

      <aside className="content-card activity-panel">
        <p className="eyebrow">ASSISTANT ACTIVITY</p>
        <h3>{t.conversation}</h3>
        <p>{t.conversationDesc}</p>
        {messages.length === 0 ? (
          <div className="activity-empty">
            <span aria-hidden="true">◌</span>
            <strong>{t.noConversation}</strong>
            <p>{french ? 'Les messages de l’assistant ne sont pas encore connectés.' : 'Assistant messages are not connected yet.'}</p>
          </div>
        ) : (
          <>
            <div className="conversation-list" aria-label={t.conversation} aria-live="polite" aria-relevant="additions">
              {messages.map((message) => (
                <div key={message.id} className={`conversation-message ${message.role}`}>
                  <div className="message-header">
                    <strong>{message.role === 'user' ? t.user : t.assistant}</strong>
                    <time dateTime={new Date(message.timestamp).toISOString()}>{formatTimestamp(message.timestamp)}</time>
                  </div>
                  <p>{message.text}</p>
                </div>
              ))}
            </div>
            <button type="button" className="text-button" onClick={clearConversation}>{t.clear}</button>
          </>
        )}
      </aside>
    </div>
  );
}
