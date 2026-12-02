import { useCallback, useEffect, useRef, useState } from 'react';
import { createViewer } from '../services/viewer';
import { ApiError, errorFeedback } from '../services/api';
import { linkedPhones, activeSessions } from '../services/dashboardLinks';
import { eligibleSessions, chooseSession, type ActiveSession, type PhoneLink } from '../services/linkContract';
import { poll } from '../services/polling';
import { askDashboard, getConversation, type ConversationEvent } from '../services/conversation';
import FrameTimeline from '../components/FrameTimeline';
export type Overview = { token: string; phones: PhoneLink[]; sessions: number; streams: number; online: boolean };
type ViewerError = { kind: 'interrupted' | 'fullscreen' | 'statistics' } | { kind: 'api'; cause: unknown };
type Props = { onOpenLinking: () => void; language: 'en' | 'fr'; dashboardToken: string; onTokenChange: (token: string) => void; onOverview?: (overview: Overview) => void };
export default function LiveSessionPage({ onOpenLinking, language, dashboardToken: token, onTokenChange, onOverview }: Props) {
  const french = language === 'fr';
  const [phones, setPhones] = useState<PhoneLink[]>([]);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [selected, setSelected] = useState('');
  const [unavailable, setUnavailable] = useState<'ended' | 'revoked' | null>(null);
  const [state, setState] = useState('offline');
  const [error, setError] = useState<ViewerError | null>(null);
  const [discoveryError, setDiscoveryError] = useState<unknown>(null);
  const [reachable, setOnline] = useState(false);
  const [observedToken, setObservedToken] = useState('');
  const online = reachable && observedToken === token;
  const [playing, setPlaying] = useState(false);
  const [playbackBlocked, setPlaybackBlocked] = useState(false);
  const [retry, setRetry] = useState(0);
  const [pausedSession, setPausedSession] = useState('');
  const [statistics, setStatistics] = useState<Record<string, number>>({});
  const [conversationEvents, setConversationEvents] = useState<ConversationEvent[]>([]);
  const [conversationError, setConversationError] = useState<unknown>(null);
  const [conversationSending, setConversationSending] = useState(false);
  const [conversationQuestion, setConversationQuestion] = useState('');
  const [now, setNow] = useState(() => Date.now());
  const video = useRef<HTMLVideoElement>(null);
  const viewerRef = useRef<ReturnType<typeof createViewer> | null>(null);
  const viewerSessionRef = useRef('');
  const sessionsRef = useRef<ActiveSession[]>([]);
  const conversationCursorRef = useRef<number | null>(null);
  const conversationRefreshRef = useRef<(() => void) | null>(null);
  const conversationTargetRef = useRef('');
  const conversationListRef = useRef<HTMLDivElement>(null);
  const conversationPinnedRef = useRef(true);
  useEffect(() => { sessionsRef.current = sessions; }, [sessions]);
  const authLost = useCallback(() => onTokenChange(''), [onTokenChange]);
  const ready = eligibleSessions(sessions, phones);
  const automatic = chooseSession(ready, selected);
  const candidate = token && online ? automatic : '';
  const target = candidate === pausedSession ? '' : candidate;
  const session = sessions.find(item => item.session_id === candidate);
  const authorizedCount = phones.filter(item => item.status === 'active').length;
  useEffect(() => {
    if (!token) return;
    return poll(async signal => {
      const links = await linkedPhones(token, signal);
      if (signal.aborted) return false;
      // Authorization is authoritative independently of the slower session list.
      setObservedToken(token); setPhones(links);
      const currentSession = sessionsRef.current.find(item => item.session_id === viewerSessionRef.current);
      const endViewing = (reason: 'ended' | 'revoked') => {
        viewerRef.current?.close();
        if (video.current) video.current.srcObject = null;
        setUnavailable(reason);
      };
      const revoked = currentSession && !links.some(link => link.link_id === currentSession.link_id && link.status === 'active');
      if (revoked) endViewing('revoked');
      const found = links.some(link => link.status === 'active') ? await activeSessions(token, signal) : [];
      if (signal.aborted) return false;
      if (!revoked && currentSession && !found.some(item => item.session_id === currentSession.session_id)) endViewing('ended');
      setSessions(found); setOnline(true); setDiscoveryError(null);
      onOverview?.({ token, phones: links.filter(link => link.status === 'active'), sessions: found.length, streams: eligibleSessions(found, links).length, online: true });
    }, error => {
      setOnline(false); setPhones([]); setSessions([]);
      onOverview?.({ token, phones: [], sessions: 0, streams: 0, online: false });
      setDiscoveryError(error);
      if (error instanceof ApiError && error.status === 401) { authLost(); return false; }
      return error instanceof ApiError && error.status === 429 ? 15000 : 6000;
    });
  }, [token, authLost, onOverview]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!target) return;
    let disposed = false;
    conversationTargetRef.current = target;
    conversationPinnedRef.current = true;
    const viewer = createViewer({ sessionId: target, token,
      onStream: stream => {
        if (disposed || !video.current) return;
        video.current.srcObject = stream;
        void video.current.play().catch(() => { if (!disposed) setPlaybackBlocked(true); });
      },
      onState: next => {
        if (disposed) return;
        setState(next);
        if (next === 'connecting') { setUnavailable(null); setError(null); setPlaying(false); setPlaybackBlocked(false); setStatistics({}); }
        if (next === 'failed' || next === 'closed') {
          setPlaying(false);
          if (video.current) video.current.srcObject = null;
          setError({ kind: 'interrupted' });
        }
      },
    });
    viewerRef.current = viewer;
    viewerSessionRef.current = target;
    void viewer.start().catch(error => {
      if (disposed) return;
      setState('failed'); setPlaying(false); setError({ kind: 'api', cause: error });
      if (video.current) video.current.srcObject = null;
      if (error instanceof ApiError && error.status === 401) authLost();
    });
    const element = video.current;
    const unload = () => {
      if (disposed) return;
      viewer.close();
      setPlaying(false); setState('closed');
      if (element) element.srcObject = null;
    };
    // Back/Forward cache may restore this mounted page with its peer already closed.
    const restore = (event: PageTransitionEvent) => { if (event.persisted && !disposed) setRetry(value => value + 1); };
    if (typeof window !== 'undefined') { window.addEventListener('pagehide', unload); window.addEventListener('pageshow', restore); }
    return () => {
      if (typeof window !== 'undefined') { window.removeEventListener('pagehide', unload); window.removeEventListener('pageshow', restore); }
      disposed = true; viewer.close(); viewerRef.current = null; viewerSessionRef.current = ''; if (element) element.srcObject = null;
    };
  }, [target, token, retry, authLost]);
  useEffect(() => {
    let disposed = false;
    conversationRefreshRef.current = null;
    conversationCursorRef.current = null;
    void Promise.resolve().then(() => {
      if (!disposed) { setConversationEvents([]); setConversationError(null); }
    });
    if (!target || !token) return () => { disposed = true; };
    const merge = (events: ConversationEvent[]) => {
      if (disposed) return;
      setConversationEvents(current => {
        const merged = new Map(current.map(event => [event.event_id, event]));
        for (const event of events) if (event.session_id === target) merged.set(event.event_id, event);
        return [...merged.values()].sort((a, b) => a.event_id - b.event_id).slice(-200);
      });
    };
    const read = async (signal: AbortSignal) => {
      const page = await getConversation(token, target, conversationCursorRef.current, signal);
      if (disposed) return false;
      merge(page.events);
      conversationCursorRef.current = page.next_cursor;
      setConversationError(null);
      return true;
    };
    conversationRefreshRef.current = () => { void read(new AbortController().signal).catch(error => { if (!disposed) setConversationError(error); }); };
    const stop = poll(read, error => {
      if (disposed) return false;
      setConversationError(error);
      if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) {
        setConversationEvents([]);
        conversationCursorRef.current = null;
        if (error instanceof ApiError && error.status === 401) { authLost(); return false; }
        return 6000;
      }
      return 8000;
    }, 3000);
    return () => { disposed = true; if (conversationTargetRef.current === target) conversationTargetRef.current = ''; conversationRefreshRef.current = null; stop(); };
  }, [target, token, authLost]);
  useEffect(() => {
    const element = conversationListRef.current;
    if (element && conversationPinnedRef.current) element.scrollTop = element.scrollHeight;
  }, [conversationEvents]);
  async function sendDashboardQuestion() {
    const question = conversationQuestion.trim();
    if (!target || !token || !question || conversationSending || question.length > 300) return;
    const requestTarget = target;
    const requestToken = token;
    setConversationSending(true);
    setConversationError(null);
    setConversationQuestion('');
    try {
      await askDashboard(requestToken, requestTarget, question);
      if (conversationTargetRef.current === requestTarget) conversationRefreshRef.current?.();
    } catch (cause) {
      if (conversationTargetRef.current === requestTarget) {
        if (cause instanceof ApiError && [401, 403, 404, 409].includes(cause.status)) {
          setConversationEvents([]);
          conversationCursorRef.current = null;
        }
        setConversationError(cause);
        setConversationQuestion(question);
      }
    } finally {
      setConversationSending(false);
    }
  }
  const seconds = session ? Math.max(0, Math.floor((now - Date.parse(session.started_at)) / 1000)) : 0;
  const duration = `${Math.floor(seconds / 3600).toString().padStart(2, '0')}:${Math.floor(seconds % 3600 / 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  const connectionLabels: Record<string, string> = french
    ? { offline: 'Hors ligne', new: 'Préparation de la connexion', connecting: 'Connexion en cours…', connected: 'Connecté, en attente de vidéo', disconnected: 'Connexion interrompue, récupération en cours…', failed: 'Échec de la connexion', closed: 'Connexion fermée' }
    : { offline: 'Offline', new: 'Preparing connection', connecting: 'Connecting…', connected: 'Connected, awaiting video', disconnected: 'Connection interrupted, recovering…', failed: 'Connection failed', closed: 'Connection closed' };
  const errorMessage = !error ? '' : error.kind === 'api' ? errorFeedback(error.cause, french) : {
    interrupted: french ? 'Diffusion interrompue. Vérifiez le téléphone puis réessayez.' : 'Stream interrupted. Check the phone, then retry.',
    fullscreen: french ? 'Plein écran indisponible.' : 'Fullscreen unavailable.',
    statistics: french ? 'Statistiques indisponibles.' : 'Statistics unavailable.',
  }[error.kind];
  const status = !token ? (french ? 'Autorisation requise' : 'Phone approval required') : target ? playing && state === 'connected' ? (french ? 'EN DIRECT' : 'LIVE') : connectionLabels[state] : candidate === pausedSession && candidate ? (french ? 'Lecteur en pause' : 'Viewer paused') : !online ? (french ? 'Connexion au serveur…' : 'Connecting to backend…') : unavailable === 'revoked' ? (french ? 'Accès révoqué' : 'Access revoked') : unavailable === 'ended' ? (french ? 'Session terminée' : 'Session ended') : !authorizedCount ? (french ? 'Autorisation du téléphone requise' : 'Phone authorization required') : (french ? 'En attente de diffusion' : 'Waiting for publisher');
  const retryViewer = Boolean(target && (state === 'failed' || state === 'closed'));
  const playViewer = Boolean(target && playbackBlocked && !retryViewer);
  const linkPhone = Boolean(!token || (online && !authorizedCount));
  const statusTone = target && playing && state === 'connected'
    ? 'is-live'
    : state === 'failed' || state === 'closed' || unavailable === 'revoked'
      ? 'is-error' : 'is-waiting';
  const emptyMessage = !token
    ? (french ? 'Demandez l\u2019acc\u00e8s depuis la page de connexion.' : 'Request access from a phone.')
    : candidate === pausedSession && candidate
      ? (french ? 'Reconnectez le lecteur pour reprendre la vidéo.' : 'Reconnect the viewer to resume video.')
      : unavailable === 'revoked'
        ? (authorizedCount
          ? (french ? 'En attente de diffusion sur les autres téléphones autorisés.' : 'Waiting for publisher on another authorized phone.')
          : (french ? 'Autorisation du téléphone requise pour afficher la vidéo.' : 'Phone authorization required to view video.'))
        : (french ? 'Démarrez l’assistant sur un téléphone autorisé pour afficher la vidéo.' : 'Start the assistant on an authorized phone to view video.');
  return <div className="page-stack">
    {token && discoveryError !== null && <p role="alert" className="error-text">{errorFeedback(discoveryError, french)}</p>}
    <div className="live-session-grid">
    <section className="content-card camera-card" aria-labelledby="camera-title">
      <div className="live-heading"><div><h3 id="camera-title">{french ? 'Caméra en direct' : 'Live camera'}</h3></div><span className={`session-badge ${statusTone}`} role="status" aria-live="polite">{status}</span></div>
      {token && ready.length > 1 && <label className="session-select">{french ? 'Choisir une session' : 'Choose a session'}<select value={automatic} onChange={event => { setSelected(event.target.value); }}><option value="">{french ? 'Sélectionner…' : 'Select…'}</option>{ready.map(item => <option key={item.session_id} value={item.session_id}>{item.phone_name} · {new Date(item.started_at).toLocaleTimeString(language)}</option>)}</select></label>}
      <div className="camera-stage">
        <video ref={video} autoPlay playsInline muted controls aria-label={french ? 'Caméra du téléphone' : 'Phone camera'} style={{ display: target ? 'block' : 'none' }} onPlaying={() => { setPlaying(true); setPlaybackBlocked(false); }} onWaiting={() => setPlaying(false)} onError={() => setPlaybackBlocked(true)} />
        {!target && <div className="camera-empty"><p>{emptyMessage}</p></div>}
      </div>
      <div className="viewer-toolbar">
        {session ? <span>{session.phone_name} · {duration} · {session.language.toUpperCase()}</span> : null}
        {candidate && <button className="secondary-button" onClick={() => setPausedSession(target ? target : '')}>{target ? (french ? 'Déconnecter le lecteur' : 'Disconnect viewer') : (french ? 'Reconnecter le lecteur' : 'Reconnect viewer')}</button>}
        {target && <button className="secondary-button" disabled={!playing} onClick={() => {
          const element = video.current;
          if (!element?.requestFullscreen) { setError({ kind: 'fullscreen' }); return; }
          void element.requestFullscreen().catch(() => setError({ kind: 'fullscreen' }));
        }}>{french ? 'Plein écran' : 'Fullscreen'}</button>}
      </div>
      {target && errorMessage && <p role="alert" className="error-text">{errorMessage}</p>}
      {retryViewer && <button type="button" className="primary-button" onClick={() => setRetry(value => value + 1)}>{french ? 'Réessayer le flux' : 'Retry live stream'}</button>}
      {playViewer && <button type="button" className="primary-button" onClick={() => { void video.current?.play().catch(() => setPlaybackBlocked(true)); }}>{french ? 'Lire la vidéo' : 'Play video'}</button>}
      {linkPhone && <button type="button" className="primary-button" onClick={onOpenLinking}>{french ? 'Connecter un téléphone' : 'Connect a phone'}</button>}
    </section>
    <section className="content-card conversation-card" aria-labelledby="conversation-title">
      <div className="live-heading"><div><h3 id="conversation-title">{french ? 'Conversation en direct' : 'Live conversation'}</h3><p className="muted-note">{french ? 'Le partage doit être autorisé par le téléphone.' : 'Conversation sharing must be enabled by the phone.'}</p></div></div>
      {Boolean(conversationError && target) && <p role="alert" className="error-text">{String(conversationError instanceof ApiError && conversationError.status === 403
        ? (french ? 'Le partage de conversation est désactivé ou les questions du dashboard ne sont pas autorisées.' : 'Conversation sharing is disabled, or dashboard questions are not allowed.')
        : String(errorFeedback(conversationError, french)))}</p>}
      {!target && <p className="camera-empty">{french ? 'Sélectionnez une session active pour voir la conversation.' : 'Select an active session to view its conversation.'}</p>}
      {target && <>
        <div ref={conversationListRef} className="conversation-list" role="log" aria-live="polite" aria-label={french ? 'Conversation de la session' : 'Session conversation'} onScroll={event => { const element = event.currentTarget; conversationPinnedRef.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80; }}>
          {conversationEvents.length === 0 && <p className="muted-note">{french ? 'Aucun message partagé pour le moment.' : 'No shared messages yet.'}</p>}
          {conversationEvents.filter(event => event.session_id === target).map(event => <article key={event.event_id} className={`conversation-message ${event.role === 'user' ? 'conversation-user' : 'conversation-assistant'}`}>
            <div className="conversation-bubble"><div className="conversation-meta"><strong>{event.role === 'user' ? (french ? 'Téléphone' : 'Phone') : 'Walklin'}</strong><time dateTime={event.timestamp}>{new Date(event.timestamp).toLocaleTimeString(language)}</time></div><p>{event.text}</p>{event.role === 'assistant' && <small>{[event.provider, event.uncertainty].filter(Boolean).join(' · ')}</small>}</div>
          </article>)}
        </div>
        <form className="conversation-compose" onSubmit={event => { event.preventDefault(); void sendDashboardQuestion(); }}>
          <label htmlFor="dashboard-question">{french ? 'Question au téléphone' : 'Ask Walklin'}</label>
          <textarea id="dashboard-question" value={conversationQuestion} maxLength={300} disabled={conversationSending} placeholder={french ? 'Décrivez la scène actuelle…' : 'Ask about the current scene…'} onChange={event => setConversationQuestion(event.target.value)} onKeyDown={event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void sendDashboardQuestion(); } }} />
          <div className="conversation-actions"><span className="muted-note">{conversationQuestion.length}/300 · {french ? 'Entrée pour envoyer, Maj+Entrée pour une nouvelle ligne.' : 'Enter sends; Shift+Enter adds a line.'}</span><button type="submit" className="primary-button" disabled={conversationSending || !conversationQuestion.trim() || conversationQuestion.length > 300}>{conversationSending ? (french ? 'Traitement…' : 'Processing…') : (french ? 'Envoyer' : 'Send')}</button></div>
        </form>
      </>}
      {Boolean(conversationError && target) && <button type="button" className="secondary-button" onClick={() => conversationRefreshRef.current?.()}>{french ? 'Réessayer la conversation' : 'Retry conversation'}</button>}
    </section>
    </div>
    {target && <FrameTimeline key={target} token={token} sessionId={target} language={language} />}
    <details className="content-card diagnostics"><summary>{french ? 'Diagnostics avancés' : 'Advanced Diagnostics'}</summary>
      <p>WebRTC: {target ? state : 'offline'}</p><p>{french ? 'Session sélectionnée' : 'Selected session'}: {target || '—'}</p>
      <button className="secondary-button" disabled={!target} onClick={() => {
        const current = viewerRef.current;
        void current?.statistics().then(result => { if (viewerRef.current === current) setStatistics(result); }).catch(() => { if (viewerRef.current === current) setError({ kind: 'statistics' }); });
      }}>{french ? 'Actualiser les statistiques vidéo' : 'Refresh video statistics'}</button>
      {target && <dl className="stream-statistics">{Object.entries(statistics).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
      <p className="muted-note">{french ? 'Vérifiez le réseau, le serveur et les autorisations.' : 'Check the network, backend availability and phone authorization.'}</p>
    </details>
  </div>;
}
