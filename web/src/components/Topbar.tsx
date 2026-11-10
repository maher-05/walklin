
import type { Page } from './Sidebar';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type TopbarProps = {
  activePage: Page;
  t: Translation;
};

export default function Topbar({ activePage, t }: TopbarProps) {
  const title =
    activePage === 'Dashboard'
      ? t.dashboard
      : activePage === 'Live Session'
        ? t.live
        : t.settings;

  return (
    <header className="topbar">
      <div>
        <p className="eyebrow">
          WALKLIN / {title.toUpperCase()}
        </p>
        <h2>{title}</h2>
      </div>

      <span className="connection-status">{t.demo}</span>
    </header>
  );
}
