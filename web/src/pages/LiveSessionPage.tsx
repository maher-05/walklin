
import { useRef, useState } from 'react';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type Message = {
  id: number;
  role: 'user' | 'assistant';
  text: string;
};

type LiveSessionPageProps = {
  t: Translation;
};

export default function LiveSessionPage({
  t,
}: LiveSessionPageProps) {
  const [demoActive, setDemoActive] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const nextId = useRef(0);

  // Start or stop the simulated session
  const toggleDemo = () => {
    setDemoActive((current) => !current);
    setMessages([]);
  };

  // Add a sample conversation
  const simulateConversation = () => {
    if (!demoActive) return;

    const id = nextId.current;
    nextId.current += 2;

    setMessages((current) => [
      ...current,
      {
        id,
        role: 'user',
        text: t.sampleQuestion,
      },
      {
        id: id + 1,
        role: 'assistant',
        text: t.sampleAnswer,
      },
    ]);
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

          <span className={`session-badge ${demoActive ? 'demo' : ''}`}>
            {demoActive ? t.demoActive : t.offline}
          </span>
        </div>

        <div className="video-placeholder">
          <div className="video-placeholder-content">
            <span className="video-icon" aria-hidden="true">◎</span>
            <h3>{demoActive ? t.running : t.noVideo}</h3>
            <p>
              {demoActive
                ? t.simulatedStream
                : t.streamPending}
            </p>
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
          <button className="primary-button" onClick={toggleDemo}>
            {demoActive ? t.stopDemo : t.startDemo}
          </button>

          <button
            className="secondary-button"
            onClick={simulateConversation}
            disabled={!demoActive}
          >
            {t.simulate}
          </button>
        </div>

        <p className="muted-note">{t.note}</p>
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
            <div className="conversation-list" aria-live="polite">
              {messages.map((message) => (
                <div
                  key={message.id}
                  className={`conversation-message ${message.role}`}
                >
                  <strong>
                    {message.role === 'user' ? t.user : t.assistant}
                  </strong>
                  <p>{message.text}</p>
                </div>
              ))}
            </div>

            <button
              className="text-button"
              onClick={() => setMessages([])}
            >
              {t.clear}
            </button>
          </>
        )}
      </aside>
    </div>
  );
}
