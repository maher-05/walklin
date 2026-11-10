
import { useState } from 'react';
import StatusCard from '../components/StatusCard';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type DashboardPageProps = {
  t: Translation;
  onOpenLiveSession: () => void;
};

type PairingStatus = 'idle' | 'unavailable';

export default function DashboardPage({
  t,
  onOpenLiveSession,
}: DashboardPageProps) {
  const [pairingCode, setPairingCode] = useState('');
  const [pairingStatus, setPairingStatus] =
    useState<PairingStatus>('idle');

  const isValidCode = /^\d{6}$/.test(pairingCode);

  // Accept only six digits.
  const handleCodeChange = (value: string) => {
    const cleaned = value.replace(/\D/g, '').slice(0, 6);

    setPairingCode(cleaned);
    setPairingStatus('idle');
  };

  // Pairing API integration will be added when the backend is ready.
  const attemptPairing = () => {
    if (!isValidCode) return;

    // Do not claim a connection until the backend confirms it.
    setPairingStatus('unavailable');
  };

  const clearPairing = () => {
    setPairingCode('');
    setPairingStatus('idle');
  };

  return (
    <div className="page-stack">
      {/* Welcome */}
      <section className="welcome-card">
        <p className="eyebrow">WALKLIN</p>

        <h3>{t.welcome}</h3>
        <p>{t.welcomeDesc}</p>

        <button
          type="button"
          className="primary-button"
          onClick={onOpenLiveSession}
        >
          {t.openLive} →
        </button>
      </section>

      {/* Device status */}
      <section
        className="stats-grid"
        aria-label={t.deviceStatus}
      >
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

      {/* Phone pairing */}
      <section className="content-card pairing-card">
        <div className="pairing-heading">
          <div>
            <p className="eyebrow">{t.connectionManagement}</p>
            <h3>{t.phonePairing}</h3>
            <p>{t.phonePairingDesc}</p>
          </div>

          <span className="pairing-status-badge">
            <span
              className="pairing-status-dot"
              aria-hidden="true"
            />
            {t.disconnected}
          </span>
        </div>

        <div className="pairing-layout">
          <div className="pairing-form">
            <label htmlFor="pairing-code">
              {t.pairingCode}
            </label>

            <p className="pairing-help">
              {t.pairingCodeHelp}
            </p>

            <input
              id="pairing-code"
              type="text"
              inputMode="numeric"
              autoComplete="one-time-code"
              maxLength={6}
              placeholder="000000"
              value={pairingCode}
              onChange={(event) =>
                handleCodeChange(event.target.value)
              }
              aria-describedby="pairing-code-hint"
            />

            <span
              id="pairing-code-hint"
              className="pairing-hint"
            >
              {pairingCode.length}/6 {t.digits}
            </span>

            <div className="pairing-actions">
              <button
                type="button"
                className="primary-button"
                onClick={attemptPairing}
                disabled={!isValidCode}
              >
                {pairingStatus === 'unavailable'
                  ? t.retryPairing
                  : t.connectPhone}
              </button>

              <button
                type="button"
                className="secondary-button"
                onClick={clearPairing}
                disabled={
                  pairingCode.length === 0 &&
                  pairingStatus === 'idle'
                }
              >
                {t.clearCode}
              </button>
            </div>

            <div
              className={`pairing-feedback ${
                pairingStatus === 'unavailable'
                  ? 'pairing-feedback-warning'
                  : ''
              }`}
              role="status"
              aria-live="polite"
            >
              {pairingStatus === 'unavailable'
                ? t.pairingUnavailable
                : t.pairingReady}
            </div>
          </div>

          <div className="pairing-device-preview">
            <span
              className="pairing-phone-icon"
              aria-hidden="true"
            >
              ▣
            </span>

            <h4>{t.phoneDevice}</h4>
            <p>{t.noPhoneConnected}</p>

            <div className="pairing-device-row">
              <span>{t.camera}</span>
              <strong>{t.disconnected}</strong>
            </div>

            <div className="pairing-device-row">
              <span>{t.microphone}</span>
              <strong>{t.disconnected}</strong>
            </div>

            <div className="pairing-device-row">
              <span>{t.connection}</span>
              <strong>{t.offline}</strong>
            </div>
          </div>
        </div>

        <p className="muted-note">
          {t.pairingPreviewNote}
        </p>
      </section>

      {/* System information */}
      <section className="content-card">
        <p className="eyebrow">WALKLIN SYSTEM</p>
        <h3>{t.pending}</h3>
        <p>{t.note}</p>
      </section>
    </div>
  );
}
