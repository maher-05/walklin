
import type { translations } from '../constants/translations';

import type { Page } from '../services/navigation';
export type { Page } from '../services/navigation';

type Translation = typeof translations.en | typeof translations.fr;

type SidebarProps = {
  activePage: Page;
  onNavigate: (page: Page) => void;
  t: Translation;
};

export default function Sidebar({
  activePage,
  onNavigate,
  t,
}: SidebarProps) {
  const pages: { id: Page; label: string; icon: string }[] = [
    { id: 'Dashboard', label: t.dashboard, icon: '▦' },
    { id: 'Live Session', label: t.live, icon: '◉' },
    { id: 'Device Linking', label: t.dashboard === 'Dashboard' ? 'Device Linking' : 'Association', icon: '↔' },
    { id: 'Settings', label: t.settings, icon: '⚙' },
  ];

  return (
    <aside className="sidebar">
      <div className="brand">
        <span className="brand-icon">W</span>
        <div>
          <h1>Walklin</h1>
          <p>{t.subtitle}</p>
        </div>
      </div>

      <nav aria-label="Main navigation">
        {pages.map((page) => (
          <button
            key={page.id}
            type="button"
            className={`nav-item ${activePage === page.id ? 'active' : ''}`}
            onClick={() => onNavigate(page.id)}
            aria-current={activePage === page.id ? 'page' : undefined}
          >
            <span aria-hidden="true">{page.icon}</span>
            {page.label}
          </button>
        ))}
      </nav>

      <div className="sidebar-footer">{t.footer}</div>
    </aside>
  );
}
