
import { request, errorFeedback } from '../services/api';
import { useEffect, useRef, useState } from 'react';
import StatusCard from '../components/StatusCard';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type DashboardPageProps = {
  t: Translation;
  language: 'en' | 'fr';
  paired: boolean;
  onPaired: (token: string) => void;
  onOpenLiveSession: () => void;
};

type PairingStatus = 'idle' | 'unavailable' | 'busy' | 'paired';

export default function DashboardPage({
  t, language, paired, onPaired,
  onOpenLiveSession,
}: DashboardPageProps) {
  const [pairingCode, setPairingCode] = useState('');
  const [pairingStatus, setPairingStatus] =
    useState<PairingStatus>('idle');

  const [error, setError] = useState('');
  const busy = useRef(false);
  const abort = useRef<AbortController | null>(null);
  useEffect(() => () => abort.current?.abort(), []);
  const french = language === 'fr';
  const isValidCode = /^\d{6}$/.test(pairingCode);

  // Accept only six digits.
  const handleCodeChange = (value: string) => {
    const cleaned = value.replace(/\D/g, '').slice(0, 6);

    setPairingCode(cleaned);
    setError('');
    setPairingStatus('idle');
  };

  const attemptPairing = async () => {
    if (!isValidCode || busy.current) return;
    busy.current = true;
    const controller = new AbortController();
    abort.current = controller;
    setPairingStatus('busy');
    setError('');
    try {
      const device = await request<{ access_token: string; device_id: string }>('/pairing/exchange', '', {
        method: 'POST', signal: controller.signal,
        body: JSON.stringify({ pairing_code: pairingCode, device_name: 'Walklin Web Dashboard', client_type: 'dashboard' }),
      });
      if (controller.signal.aborted) return;
      if (!device?.access_token || !device.device_id) throw new Error('Invalid pairing response');
      onPaired(device.access_token);
      setPairingCode('');
      setPairingStatus('paired');
    } catch (error) {
      if (!controller.signal.aborted) {
        setError(errorFeedback(error, french));
        setPairingStatus('unavailable');
      }
    } finally { busy.current = false; }
  };

  const clearPairing = () => {
    setPairingCode('');
    setError('');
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
            <h3>{french ? 'Appairage du tableau de bord' : 'Dashboard pairing'}</h3>
            <p>{french ? 'Authentifiez ce navigateur avec un nouveau code du serveur.' : 'Authenticate this browser with a fresh server pairing code.'}</p>
          </div>

          <span className="pairing-status-badge">
            <span
              className="pairing-status-dot"
              aria-hidden="true"
            />
            {paired ? (french ? 'Appairé' : 'Paired') : t.disconnected}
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
              disabled={pairingStatus === 'busy'}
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
                onClick={() => { void attemptPairing(); }}
                disabled={!isValidCode || pairingStatus === 'busy'}
              >
                {pairingStatus === 'unavailable'
                  ? t.retryPairing
                  : (french ? 'Appairer le navigateur' : 'Pair browser')}
              </button>

              <button
                type="button"
                className="secondary-button"
                onClick={clearPairing}
                disabled={
                  pairingStatus === 'busy' || pairingCode.length === 0 &&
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
              {error || (pairingStatus === 'busy' ? (french ? 'Connexion...' : 'Connecting...') : paired ? (french ? 'Navigateur appairé. Ouvrez la session en direct.' : 'Browser paired. Open Live Session.') : t.pairingReady)}
            </div>
          </div>

          <div className="pairing-device-preview">
            <span
              className="pairing-phone-icon"
              aria-hidden="true"
            >
              ▣
            </span>

            <h4>{french ? 'Tableau de bord' : 'Dashboard'}</h4>
            <p>{paired ? (french ? 'Navigateur appairé' : 'Browser paired') : t.disconnected}</p>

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
              <strong>{paired ? (french ? 'Appairé' : 'Paired') : t.offline}</strong>
            </div>
          </div>
        </div>

        <p className="muted-note">
          {french ? 'Appairez séparément le téléphone. Le jeton du navigateur reste en mémoire jusqu’au rechargement.' : 'Pair the phone separately. The browser token stays in memory until reload.'}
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
