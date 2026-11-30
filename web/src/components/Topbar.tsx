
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
      ? t.live
      : activePage === 'Live Session'
        ? t.live
        : activePage === 'Device Linking' ? t.phones : t.settings;

  return (
    <header className="topbar">
      <h2>{title}</h2>

    </header>
  );
}
