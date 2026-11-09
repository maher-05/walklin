
import { useEffect, useRef, useState } from 'react';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type Message = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
  timestamp: number;
};

type LiveSessionPageProps = {
  t: Translation;
  language: 'en' | 'fr';
};

export default function LiveSessionPage({
  t,
  language,
}: LiveSessionPageProps) {
  const [demoActive, setDemoActive] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const nextId = useRef(0);

  // Count elapsed time only while the demo session is running.
  useEffect(() => {
    if (!demoActive) return;

    const interval = window.setInterval(() => {
      setElapsedSeconds((current) => current + 1);
    }, 1000);

    return () => window.clearInterval(interval);
  }, [demoActive]);

  // Convert elapsed seconds to HH:MM:SS.
  const formatDuration = (seconds: number) => {
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    const remainingSeconds = seconds % 60;

    return [hours, minutes, remainingSeconds]
      .map((value) => String(value).padStart(2, '0'))
      .join(':');
  };

  // Format message time using the selected language.
  const formatTimestamp = (timestamp: number) => {
    return new Intl.DateTimeFormat(
      language === 'fr' ? 'fr-FR' : 'en-US',
      {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      },
    ).format(new Date(timestamp));
  };

  // Start or stop a simulated session.
  const toggleDemo = () => {
    setDemoActive((current) => !current);
    setElapsedSeconds(0);
    setMessages([]);
  };

  // Generate a sample question and answer.
  const simulateConversation = () => {
    if (!demoActive) return;

    const id = nextId.current;
    nextId.current += 2;
    const timestamp = Date.now();

    setMessages((current) => [
      ...current,
      {
        id,
        role: 'user',
        text: t.sampleQuestion,
        timestamp,
      },
      {
        id: id + 1,
        role: 'assistant',
        text: t.sampleAnswer,
        timestamp: timestamp + 1,
      },
    ]);
  };

  // Ask for confirmation before deleting messages.
  const clearConversation = () => {
    if (window.confirm(t.confirmClear)) {
      setMessages([]);
    }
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

          <span
            className={`session-badge ${demoActive ? 'demo' : ''}`}
            role="status"
          >
            {demoActive ? t.demoActive : t.offline}
          </span>
        </div>

        <div className="session-timer">
          <span>{t.sessionDuration}</span>
          <strong aria-label={`${t.sessionDuration}: ${formatDuration(elapsedSeconds)}`}>
            {formatDuration(elapsedSeconds)}
          </strong>
        </div>

        <div className={`video-placeholder ${demoActive ? 'video-demo-active' : ''}`}>
          <div className="video-placeholder-content">
            <span className="video-icon" aria-hidden="true">
              ◎
            </span>

            <h3>{demoActive ? t.running : t.noVideo}</h3>

            <p>
              {demoActive
                ? t.simulatedStream
                : t.streamPending}
            </p>

            {demoActive && (
              <span className="video-demo-indicator">
                <span className="demo-indicator-dot" aria-hidden="true" />
                {t.demoOnly}
              </span>
            )}
          </div>
        </div>

        <div className="session-devices">
          <div className="device-info">
            <span>{t.camera}</span>
            <strong>{t.disconnected}</strong>
          </div>

          <div className="device-info">
            <span>{t.microphone}</span>
            <strong>{t.disconnected}</strong>
          </div>

          <div className="device-info">
            <span>{t.assistant}</span>
            <strong>
              {demoActive ? t.demoOnly : t.unavailable}
            </strong>
          </div>
        </div>

        <div className="demo-controls">
          <button
            type="button"
            className="primary-button"
            onClick={toggleDemo}
          >
            {demoActive ? t.stopDemo : t.startDemo}
          </button>

          <button
            type="button"
            className="secondary-button"
            onClick={simulateConversation}
            disabled={!demoActive}
          >
            {t.simulate}
          </button>
        </div>

        <p className="muted-note">{t.note}</p>

        <div className="sr-only" role="status" aria-live="polite">
          {demoActive ? t.demoActive : t.offline}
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
            <p>{t.startPrompt}</p>
          </div>
        ) : (
          <>
            <div
              className="conversation-list"
              aria-label={t.conversation}
              aria-live="polite"
              aria-relevant="additions"
            >
              {messages.map((message) => (
                <div
                  key={message.id}
                  className={`conversation-message ${message.role}`}
                >
                  <div className="message-header">
                    <strong>
                      {message.role === 'user'
                        ? t.user
                        : t.assistant}
                    </strong>

                    <time dateTime={new Date(message.timestamp).toISOString()}>
                      {formatTimestamp(message.timestamp)}
                    </time>
                  </div>

                  <p>{message.text}</p>
                </div>
              ))}
            </div>

            <button
              type="button"
              className="text-button"
              onClick={clearConversation}
            >
              {t.clear}
            </button>
          </>
        )}
      </aside>
    </div>
  );
}
