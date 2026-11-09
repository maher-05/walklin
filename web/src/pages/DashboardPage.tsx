
import StatusCard from '../components/StatusCard';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type DashboardPageProps = {
  t: Translation;
  onOpenLiveSession: () => void;
};

export default function DashboardPage({
  t,
  onOpenLiveSession,
}: DashboardPageProps) {
  return (
    <div className="page-stack">
      <section className="welcome-card">
        <p className="eyebrow">WALKLIN</p>
        <h3>{t.welcome}</h3>
        <p>{t.welcomeDesc}</p>

        <button
          className="primary-button"
          onClick={onOpenLiveSession}
        >
          {t.openLive} →
        </button>
      </section>

      <section className="stats-grid" aria-label="Assistant status">
        <StatusCard
          title={t.assistant}
          status={t.notConnected}
          description={t.waitingBackend}
          icon="✦"
        />

        <StatusCard
          title={t.camera}
          status={t.notConnected}
          description={t.noStream}
          icon="▣"
        />

        <StatusCard
          title={t.microphone}
          status={t.notConnected}
          description={t.noAudio}
          icon="◉"
        />
      </section>

      <section className="content-card">
        <p className="eyebrow">WALKLIN SYSTEM</p>
        <h3>{t.pending}</h3>
        <p>{t.note}</p>
      </section>
    </div>
  );
}
