import { useCallback, useEffect, useRef, useState } from 'react';
import { createViewer } from '../services/viewer';
import { ApiError, errorFeedback } from '../services/api';
import { linkedPhones, activeSessions } from '../services/dashboardLinks';
import { eligibleSessions, chooseSession, type ActiveSession, type PhoneLink } from '../services/linkContract';
import { poll } from '../services/polling';
import DeviceLinking from '../components/DeviceLinking';
import type { translations } from '../constants/translations';
export type Overview = { token: string; phones: number; sessions: number; online: boolean };
type ViewerError = { kind: 'interrupted' | 'fullscreen' | 'statistics' } | { kind: 'api'; cause: unknown };
type Props = { onOpenLinking?: () => void; t: typeof translations.en | typeof translations.fr; language: 'en' | 'fr'; dashboardToken: string; onTokenChange: (token: string) => void; onOverview?: (overview: Overview) => void };
export default function LiveSessionPage({ onOpenLinking, language, dashboardToken: token, onTokenChange, onOverview }: Props) {
  const french = language === 'fr';
  const [phones, setPhones] = useState<PhoneLink[]>([]);
  const [sessions, setSessions] = useState<ActiveSession[]>([]);
  const [selected, setSelected] = useState('');
  const [manualId, setManualId] = useState('');
  const [manual, setManual] = useState('');
  const [tokenDraft, setTokenDraft] = useState('');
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
  const [now, setNow] = useState(() => Date.now());
  const video = useRef<HTMLVideoElement>(null);
  const viewerRef = useRef<ReturnType<typeof createViewer> | null>(null);
  const viewerSessionRef = useRef('');
  const sessionsRef = useRef<ActiveSession[]>([]);
  useEffect(() => { sessionsRef.current = sessions; }, [sessions]);
  const authLost = useCallback(() => onTokenChange(''), [onTokenChange]);
  const ready = eligibleSessions(sessions, phones);
  const automatic = chooseSession(ready, selected);
  const candidate = token ? manual || (online ? automatic : '') : '';
  const target = candidate === pausedSession ? '' : candidate;
  const session = sessions.find(item => item.session_id === target);
  const authorizedCount = phones.filter(item => item.status === 'active').length;
  useEffect(() => {
    if (!token) return;
    return poll(async signal => {
      const links = await linkedPhones(token, signal);
      if (signal.aborted) return false;
      // Authorization is authoritative independently of the slower session list.
      setObservedToken(token); setPhones(links);
      setManual(current => current && sessionsRef.current.some(item => item.session_id === current && !links.some(link => link.link_id === item.link_id && link.status === 'active')) ? '' : current);
      const currentSession = sessionsRef.current.find(item => item.session_id === viewerSessionRef.current);
      if (currentSession && !links.some(link => link.link_id === currentSession.link_id && link.status === 'active')) {
        viewerRef.current?.close();
        if (video.current) video.current.srcObject = null;
      }
      const found = links.some(link => link.status === 'active') ? await activeSessions(token, signal) : [];
      if (signal.aborted) return false;
      setSessions(found); setOnline(true); setDiscoveryError(null);
      onOverview?.({ token, phones: links.filter(link => link.status === 'active').length, sessions: found.length, online: true });
      // Diagnostics must also close when an authorization disappears.
      setManual(current => current && found.some(item => item.session_id === current && links.some(link => link.link_id === item.link_id && link.status === 'active')) ? current : '');
    }, error => {
      setOnline(false); setPhones([]); setSessions([]);
      if (error instanceof ApiError && [401, 403].includes(error.status)) setManual('');
      onOverview?.({ token, phones: 0, sessions: 0, online: false });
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
    const viewer = createViewer({ sessionId: target, token,
      onStream: stream => {
        if (disposed || !video.current) return;
        video.current.srcObject = stream;
        void video.current.play().catch(() => { if (!disposed) setPlaybackBlocked(true); });
      },
      onState: next => {
        if (disposed) return;
        setState(next);
        if (next === 'connecting') { setError(null); setPlaying(false); setPlaybackBlocked(false); setStatistics({}); }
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
  const status = !token ? (french ? 'Appairage requis' : 'Backend pairing required') : target ? playing && state === 'connected' ? (french ? 'EN DIRECT' : 'LIVE') : connectionLabels[state] : candidate === pausedSession && candidate ? (french ? 'Lecteur en pause' : 'Viewer paused') : !online ? (french ? 'Connexion au serveur…' : 'Connecting to backend…') : !authorizedCount ? (french ? 'Autorisation du téléphone requise' : 'Phone authorization required') : (french ? 'En attente de diffusion' : 'Waiting for publisher');
  return <div className="page-stack">
    <section className="stats-grid" aria-label={french ? 'Vue d’ensemble' : 'Overview'}>
      <div className="content-card"><p className="eyebrow">{french ? 'SERVEUR' : 'BACKEND'}</p><strong>{!token ? (french ? 'Appairage requis' : 'Pairing required') : online ? (french ? 'Connecté' : 'Connected') : (french ? 'Indisponible' : 'Unavailable')}</strong></div>
      <div className="content-card"><p className="eyebrow">{french ? 'TÉLÉPHONES AUTORISÉS' : 'AUTHORIZED PHONES'}</p><strong className="metric">{token ? authorizedCount : 0}</strong></div>
      <div className="content-card"><p className="eyebrow">{french ? 'SESSIONS ACTIVES' : 'ACTIVE SESSIONS'}</p><strong className="metric">{token ? sessions.length : 0}</strong></div>
    </section>
    {token && discoveryError !== null && <p role="alert" className="error-text">{errorFeedback(discoveryError, french)}</p>}
    <div className="monitor-layout"><section className="content-card">
      <div className="live-heading"><div><p className="eyebrow">WALKLIN / LIVE</p><h3>{french ? 'Caméra en direct' : 'Live camera'}</h3></div><span className="session-badge" role="status">{status}</span></div>
      {token && ready.length > 1 && <label className="session-select">{french ? 'Choisir une session' : 'Choose a session'}<select value={automatic} onChange={event => { setManual(''); setSelected(event.target.value); }}><option value="">{french ? 'Sélectionner…' : 'Select…'}</option>{ready.map(item => <option key={item.session_id} value={item.session_id}>{item.phone_name} · {new Date(item.started_at).toLocaleTimeString(language)} · {item.session_id.slice(0, 8)}</option>)}</select></label>}
      <div className="camera-stage">
        <video ref={video} autoPlay playsInline muted controls aria-label={french ? 'Caméra du téléphone' : 'Phone camera'} style={{ display: target ? 'block' : 'none' }} onPlaying={() => { setPlaying(true); setPlaybackBlocked(false); }} onWaiting={() => setPlaying(false)} onError={() => setPlaybackBlocked(true)} />
        {!target && <div className="camera-empty"><span aria-hidden="true">◉</span><h3>{status}</h3><p>{french ? 'Autorisez ce navigateur sur le téléphone, puis démarrez l’assistant.' : 'Authorize this browser on your phone, then start the assistant.'}</p></div>}
      </div>
      <div className="viewer-toolbar"><span>{session?.phone_name || 'Walklin'} · {duration}</span><button className="secondary-button" disabled={!target} onClick={() => { void video.current?.requestFullscreen?.().catch(() => setError({ kind: 'fullscreen' })); }}>{french ? 'Plein écran' : 'Fullscreen'}</button></div>
      {candidate && <button className="secondary-button" onClick={() => setPausedSession(target ? target : '')}>{target ? (french ? 'Déconnecter le lecteur' : 'Disconnect viewer') : (french ? 'Reprendre la vidéo' : 'Resume video')}</button>}
      {target && errorMessage && <p role="alert" className="error-text">{errorMessage}</p>}
      {target && (state === 'failed' || state === 'closed') && <button className="primary-button" onClick={() => setRetry(value => value + 1)}>{french ? 'Réessayer la connexion' : 'Retry connection'}</button>}
      {target && playbackBlocked && <button className="primary-button" onClick={() => { void video.current?.play().catch(() => setPlaybackBlocked(true)); }}>{french ? 'Lire la vidéo' : 'Play video'}</button>}
      <p className="muted-note">{french ? 'Une autorisation ne signifie pas qu’une caméra diffuse. Aucun son du téléphone n’est transmis.' : 'An authorized phone is not necessarily streaming. Phone audio is not transmitted.'}</p>
      <p className="muted-note">{french
        ? 'Les commandes et les résultats IA sont disponibles sur le téléphone qui diffuse.'
        : 'Use the streaming phone to run AI tools and view their results.'}</p>
      {session ? <p className="muted-note">{french ? 'Langue de la session' : 'Session language'} · {session.language.toUpperCase()}</p> : null}
    </section>
    {token && onOpenLinking ? <section className="content-card"><h3>{french ? 'Autorisation du téléphone' : 'Phone authorization'}</h3><button className="primary-button" onClick={onOpenLinking}>{french ? 'Associer un téléphone' : 'Link your phone'}</button></section> : token ? <DeviceLinking key={token} token={token} french={french} onAuthLost={authLost} /> : <section className="content-card"><h3>{french ? 'Commencer par l’appairage' : 'Pair the browser first'}</h3><p>{french ? 'Ouvrez Vue d’ensemble et utilisez le code à six chiffres du serveur.' : 'Open Dashboard and enter the server’s six-digit pairing code.'}</p></section>}
    </div>
    <section className="content-card"><p className="eyebrow">{french ? 'APPAREILS ASSOCIÉS' : 'LINKED DEVICES'}</p><h3>{french ? 'Téléphones autorisés' : 'Connected phones'}</h3>
      {!token || phones.length === 0 ? <p>{french ? 'Aucun téléphone autorisé.' : 'No authorized phones yet.'}</p> : <ul className="phone-list">{phones.map(phone => <li key={phone.link_id}><div><strong>{phone.phone_name}</strong><small>{new Date(phone.approved_at).toLocaleString(language)}</small></div><span>{phone.status === 'active' ? (french ? 'Autorisé' : 'Authorized') : (french ? 'Révoqué' : 'Revoked')}</span></li>)}</ul>}
    </section>
    <details className="content-card diagnostics"><summary>{french ? 'Diagnostics avancés' : 'Advanced Diagnostics'}</summary>
      <p>{french ? 'Les requêtes restent soumises à l’autorisation du serveur. Les jetons restent en mémoire.' : 'Requests remain subject to backend authorization. Tokens remain in memory.'}</p>
      <label>{french ? 'ID de session' : 'Session ID'}<input value={manualId} autoComplete="off" onChange={event => setManualId(event.target.value)} /></label>
      <label>{french ? 'Jeton dashboard' : 'Dashboard access token'}<input type="password" value={tokenDraft} autoComplete="off" onChange={event => setTokenDraft(event.target.value)} /></label>
      <button className="secondary-button" disabled={!tokenDraft.trim()} onClick={() => {
        const nextToken = tokenDraft.trim();
        setManual(''); setSelected(''); setPausedSession(''); setTokenDraft('');
        onTokenChange(nextToken);
      }}>{french ? 'Utiliser ce jeton' : 'Apply dashboard token'}</button>
      <button className="secondary-button" disabled={!token || !manualId.trim()} onClick={() => { setManual(manualId.trim()); setPausedSession(''); setRetry(value => value + 1); }}>{french ? 'Connecter manuellement' : 'Connect manually'}</button>
      <p>WebRTC: {target ? state : 'offline'}</p><p>{french ? 'Session sélectionnée' : 'Selected session'}: {target || '—'}</p>
      <button className="secondary-button" disabled={!target} onClick={() => {
        const current = viewerRef.current;
        void current?.statistics().then(result => { if (viewerRef.current === current) setStatistics(result); }).catch(() => { if (viewerRef.current === current) setError({ kind: 'statistics' }); });
      }}>{french ? 'Actualiser les statistiques vidéo' : 'Refresh video statistics'}</button>
      {target && <dl className="stream-statistics">{Object.entries(statistics).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value}</dd></div>)}</dl>}
      <p className="muted-note">{french ? 'ICE utilise le réseau local. Vérifiez le Wi-Fi, le serveur et les autorisations.' : 'ICE uses the local network. Check Wi-Fi, backend availability and phone authorization.'}</p>
    </details>
  </div>;
}
