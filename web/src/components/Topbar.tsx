
import type { Page } from './Sidebar';
import type { translations } from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type TopbarProps = {
  activePage: Page;
  t: Translation;
  paired: boolean;
};

export default function Topbar({ activePage, t, paired }: TopbarProps) {
  const title =
    activePage === 'Dashboard'
      ? t.dashboard
      : activePage === 'Live Session'
        ? t.live
        : activePage === 'Device Linking' ? (t.dashboard === 'Dashboard' ? 'Device Linking' : 'Association') : t.settings;

  return (
    <header className="topbar">
      <div>
        <p className="eyebrow">
          WALKLIN / {title.toUpperCase()}
        </p>
        <h2>{title}</h2>
      </div>

      <span className="connection-status">{paired ? t.paired : t.disconnected}</span>
    </header>
  );
}
