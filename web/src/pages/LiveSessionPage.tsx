import { useCallback, useEffect, useRef, useState } from 'react';
import { createViewer } from '../services/viewer';
import { errorFeedback } from '../services/api';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;
type Message = { id: number; role: 'user' | 'assistant'; text: string; timestamp: number };
type LiveSessionPageProps = { t: Translation; language: 'en' | 'fr'; dashboardToken: string; onTokenChange: (token: string) => void };

export default function LiveSessionPage({ t, language, dashboardToken, onTokenChange }: LiveSessionPageProps) {
  const [sessionId, setSessionId] = useState('');
  const [connectionState, setConnectionState] = useState<'offline' | 'connecting' | 'connected' | 'disconnected'>('offline');
  const [errorMessage, setErrorMessage] = useState('');
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [messages, setMessages] = useState<Message[]>([]);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const viewerRef = useRef<ReturnType<typeof createViewer> | null>(null);
  const [playbackError, setPlaybackError] = useState(false);
  const [hasFrames, setHasFrames] = useState(false);
  const attemptRef = useRef(0);
  const startedAtRef = useRef<number | null>(null);

  const french = language === 'fr';
  const isConnected = connectionState === 'connected';
  const isDisconnected = connectionState === 'disconnected';
  const isConnecting = connectionState === 'connecting';

  const disconnect = useCallback(() => {
    attemptRef.current += 1;
    viewerRef.current?.close();
    viewerRef.current = null;
    setPlaybackError(false);
    setHasFrames(false);
    if (videoRef.current) videoRef.current.srcObject = null;
    startedAtRef.current = null;
    setConnectionState('offline');
    setElapsedSeconds(0);
  }, []);

  useEffect(() => () => {
    attemptRef.current += 1;
    viewerRef.current?.close();
    viewerRef.current = null;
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
    setErrorMessage('');
    setConnectionState('connecting');
    const viewer = createViewer({
      sessionId: id, token,
      onStream: stream => {
        if (attemptRef.current !== attempt || !videoRef.current) return;
        videoRef.current.srcObject = stream;
        void videoRef.current.play().catch(() => {
          if (attemptRef.current === attempt) setPlaybackError(true);
        });
      },
      onState: state => {
        if (attemptRef.current !== attempt) return;
        if (state === 'connected') {
          startedAtRef.current ??= Date.now();
          setConnectionState('connected');
          setErrorMessage('');
        } else if (state === 'disconnected') {
          setConnectionState('disconnected');
          setErrorMessage(french ? 'Réseau interrompu. Reconnexion en cours...' : 'Network interrupted. Reconnecting...');
        } else if (state === 'failed' || state === 'closed') {
          disconnect();
          setErrorMessage(french ? 'Flux interrompu. Vérifiez le téléphone et réessayez.' : 'Stream interrupted. Check the phone and retry.');
        }
      },
    });
    viewerRef.current = viewer;
    try {
      await viewer.start();
    } catch (error) {
      if (attemptRef.current !== attempt) return;
      disconnect();
      setErrorMessage(errorFeedback(error, french));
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
            <p>{french ? 'Caméra du téléphone via le serveur Application Backend.' : 'Phone camera through the Application Backend.'}</p>
          </div>
          <span className={`session-badge ${isConnected ? 'demo' : ''}`} role="status">
            {isConnected ? (hasFrames ? (french ? 'EN DIRECT' : 'LIVE') : (french ? 'Connecté, attente vidéo' : 'Connected, awaiting video')) : isDisconnected ? t.disconnected : isConnecting ? (french ? 'Connexion...' : 'Connecting...') : t.offline}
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
            onPlaying={() => setHasFrames(true)}
            controls
            onError={() => setPlaybackError(true)}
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

        {playbackError && <div role="alert">
          <p>{french ? 'Lecture vidéo interrompue.' : 'Video playback interrupted.'}</p>
          <button type="button" className="secondary-button" onClick={() => {
            void videoRef.current?.play().then(() => setPlaybackError(false)).catch(() => setPlaybackError(true));
          }}>{french ? 'Lire la vidéo' : 'Play video'}</button>
        </div>}
        <div className="demo-controls" style={{ display: 'flex', flexDirection: 'column', gap: 12, marginTop: 18 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span>{french ? 'ID de session' : 'Session ID'}</span>
            <input value={sessionId} onChange={(e) => setSessionId(e.target.value)} disabled={isConnecting || isConnected || isDisconnected}
              placeholder={french ? 'ID de session du téléphone' : 'Session ID from phone/backend'}
              autoComplete="off" style={{ padding: 12, borderRadius: 8, width: '100%', boxSizing: 'border-box' }} />
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 5 }}>
            <span>{french ? 'Jeton du tableau de bord' : 'Dashboard access token'}</span>
            <input type="password" value={dashboardToken} onChange={(e) => onTokenChange(e.target.value)} disabled={isConnecting || isConnected || isDisconnected}
              placeholder={french ? 'Jeton du client dashboard' : 'Token issued to dashboard client'}
              autoComplete="off" style={{ padding: 12, borderRadius: 8, width: '100%', boxSizing: 'border-box' }} />
          </label>
          <button type="button" className="primary-button" onClick={isConnecting || isConnected || isDisconnected ? disconnect : () => { void connect(); }}>
            {isConnecting ? (french ? 'Annuler' : 'Cancel') : isConnected || isDisconnected ? (french ? 'Déconnecter' : 'Disconnect') : (french ? 'Voir la caméra en direct' : 'View Live Camera')}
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
              <p>{french ? 'Historique en attente du contrat API.' : 'History awaiting the API contract.'}</p>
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
        <p>{french ? 'Réponses en attente du contrat API.' : 'Responses awaiting the API contract.'}</p>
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
