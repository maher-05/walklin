import StatusCard from '../components/StatusCard';
import type { translations } from '../constants/translations';
import type { BackendStatus } from '../services/health';
import type { Overview } from './LiveSessionPage';

type Translation = typeof translations.en | typeof translations.fr;

type DashboardPageProps = {
  t: Translation;
  language: 'en' | 'fr';
  paired: boolean;
  overview?: Overview;
  backendStatus?: BackendStatus;
  onOpenLiveSession: () => void;
  onOpenLinking: () => void;
};

export default function DashboardPage({
  t, language, paired, overview, backendStatus = 'checking',
  onOpenLiveSession, onOpenLinking,
}: DashboardPageProps) {
  const french = language === 'fr';

  return (
    <div className="page-stack">
      {/* Welcome */}
      <section className="welcome-card">
        <h3>{t.welcome}</h3>
        <p>{t.welcomeDesc}</p>

        <div className="dashboard-actions">
          <button type="button" className="primary-button" onClick={onOpenLiveSession}>{t.openLive}</button>
          <button type="button" className="secondary-button" onClick={onOpenLinking}>{french ? 'Associer un téléphone' : 'Link your phone'}</button>
        </div>
      </section>

      {/* Device status */}
      <section
        className="stats-grid"
        aria-label={t.deviceStatus}
      >
        <StatusCard
          title="Application Backend"
          status={backendStatus === 'online' ? (french ? 'Connecté' : 'Connected') : backendStatus === 'offline' ? (french ? 'Indisponible' : 'Unavailable') : (french ? 'Vérification' : 'Checking connection')}
          description={french ? 'Authentification propre à ce navigateur' : 'Authentication belongs to this browser'}
          icon="✦"
        />

        <StatusCard
          title={french ? 'Téléphones autorisés' : 'Authorized phones'}
          status={paired && overview?.online ? String(overview.phones.length) : '—'}
          description={french ? 'Autorisations accordées par le téléphone' : 'Permissions granted on the phone'}
          icon="▣"
        />

        <StatusCard
          title={french ? 'Sessions actives' : 'Active sessions'}
          status={paired && overview?.online ? String(overview.sessions) : '—'}
          description={paired && overview?.online
            ? (french ? `Flux disponibles · ${overview.streams}` : `Available streams · ${overview.streams}`)
            : (french ? 'En attente des données autorisées' : 'Waiting for authorized session data')}
          icon="◉"
        />
      </section>

    </div>
  );
}
