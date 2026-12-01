import StatusCard from '../components/StatusCard';
import type { translations } from '../constants/translations';
import type { BackendStatus } from '../services/health';
import type { Overview } from './LiveSessionPage';

type Translation = typeof translations.en | typeof translations.fr;

type DashboardPageProps = {
  t: Translation;
  paired: boolean;
  overview?: Overview;
  backendStatus?: BackendStatus;
};

export default function DashboardPage({
  t, paired, overview, backendStatus = 'checking',
}: DashboardPageProps) {
  const backendLabel = backendStatus === 'online'
    ? t.backendConnected
    : backendStatus === 'offline' ? t.backendUnavailable : t.backendChecking;
  const phoneLabel = !paired
    ? t.phoneLinkRequired
    : !overview?.online ? t.phoneStatusUnavailable
      : overview.phones.length === 0 ? t.noAuthorizedPhones
        : t.authorizedPhoneCount(overview.phones.length);
  const cameraLabel = overview?.online && overview.streams > 0
    ? t.liveStreamAvailable
    : overview?.online && overview.sessions > 0 ? t.waitingForCamera : t.noCameraSession;

  return (
    <section className="dashboard-status" aria-label={t.deviceStatus}>
      <StatusCard title={t.backendStatus} status={backendLabel} state={backendStatus} />
      <StatusCard title={t.phoneAuthorization} status={phoneLabel} state={paired && overview?.online && overview.phones.length > 0 ? 'online' : 'waiting'} />
      <StatusCard title={t.cameraSession} status={cameraLabel} state={overview?.online && overview.streams > 0 ? 'online' : 'waiting'} />
    </section>
  );
}
