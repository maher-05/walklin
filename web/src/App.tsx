
import { useCallback, useEffect, useRef, useState } from 'react';
import { watchBackend, type BackendStatus } from './services/health';
import DeviceLinking from './components/DeviceLinking';
import { pageFromHash, routes } from './services/navigation';

// Navigation components
import Sidebar, { type Page } from './components/Sidebar';
import Topbar from './components/Topbar';

// Dashboard pages
import DashboardPage from './pages/DashboardPage';
import LiveSessionPage, { type Overview } from './pages/LiveSessionPage';
import SettingsPage from './pages/SettingsPage';

// Language translations
import {
  translations,
  type Language,
} from './constants/translations';

// Application styling
import './App.css';

export default function App() {
  const [backendStatus, setBackendStatus] = useState<BackendStatus>('checking');
  useEffect(() => watchBackend(setBackendStatus), []);
  const [dashboardToken, setDashboardToken] = useState('');
  const [authorizationExpired, setAuthorizationExpired] = useState(false);
  const changeDashboardToken = useCallback((next: string) => { setAuthorizationExpired(!next); setDashboardToken(next); }, []);
  const [overview, setOverview] = useState<Overview>({ token: '', phones: [], sessions: 0, streams: 0, online: false });
  // Track the currently selected page
  const [activePage, setActivePage] = useState<Page>(() => pageFromHash(location.hash));
  const [reducedMotion, setReducedMotion] = useState(() => { try { return localStorage.getItem('walklin-reduced-motion') === 'true'; } catch { return false; } });
  const [storageError, setStorageError] = useState(false);
  const mainContent = useRef<HTMLElement | null>(null);
  const previousPage = useRef(activePage);
  const navigate = (page: Page) => {
    location.hash = routes[page];
    setActivePage(page === 'Live Session' ? 'Dashboard' : page);
  };
  useEffect(() => { const update = () => setActivePage(pageFromHash(location.hash)); window.addEventListener('hashchange', update); return () => window.removeEventListener('hashchange', update); }, []);
  useEffect(() => {
    if (previousPage.current !== activePage) {
      previousPage.current = activePage;
      mainContent.current?.focus();
    }
  }, [activePage]);
  const changeMotion = (value: boolean) => { setReducedMotion(value); try { localStorage.setItem('walklin-reduced-motion', String(value)); setStorageError(false); } catch { setStorageError(true); } };

  // Load the saved language preference
  const [language, setLanguage] = useState<Language>(() => {
    try {
      const savedLanguage = localStorage.getItem('walklin-language');

      return savedLanguage === 'fr' ? 'fr' : 'en';
    } catch {
      return 'en';
    }
  });

  useEffect(() => { document.documentElement.lang = language; }, [language]);

  // Change language and save the preference
  const changeLanguage = (nextLanguage: Language) => {
    setLanguage(nextLanguage);

    try {
      localStorage.setItem('walklin-language', nextLanguage);
    } catch {
      setStorageError(true);
    }
  };

  // Get the translations for the selected language
  const t = translations[language];
  const authorizedOverview = overview.token === dashboardToken && overview.online ? overview : undefined;

  return (
    <div className="app-layout" data-reduced-motion={reducedMotion}>
      <a className="skip-link" href="#main-content" onClick={event => { event.preventDefault(); document.getElementById('main-content')?.focus(); }}>{language === 'fr' ? 'Aller au contenu' : 'Skip to content'}</a>
      {/* Sidebar navigation */}
      <Sidebar
        activePage={activePage}
        onNavigate={navigate}
        t={t}
      />

      {/* Main application content */}
      <main id="main-content" ref={mainContent} tabIndex={-1} className="main-content">
        {authorizationExpired && <p role="alert">{language === 'fr' ? 'Autorisation expirée. Demandez de nouveau l\u2019acc\u00e8s au t\u00e9l\u00e9phone.' : 'Authorization expired. Request access from a phone again.'}</p>}
        {storageError && <p role="alert">{language === 'fr' ? 'Préférences non enregistrées.' : 'Preferences could not be saved.'}</p>}
        {/* Page title and demo status */}
        <Topbar
          activePage={activePage}
          t={t}
        />

        {/* The camera monitor is the dashboard landing view. */}
        {activePage === 'Dashboard' && (
          <DashboardPage
            t={t}
            paired={!!dashboardToken}
            backendStatus={backendStatus}
            overview={authorizedOverview}
          />
        )}

        {/* Keep the WebRTC viewer mounted across navigation to preserve its session. */}
        <div hidden={activePage !== 'Dashboard'} className="live-session-container">
          <LiveSessionPage onOpenLinking={() => navigate('Device Linking')} language={language} dashboardToken={dashboardToken} onTokenChange={changeDashboardToken} onOverview={setOverview} />
        </div>

        {activePage === 'Device Linking' && (<div className="page-stack">
          <DeviceLinking french={language === 'fr'} onAuthorized={token => { changeDashboardToken(token); navigate('Dashboard'); }} />
          {dashboardToken && <section className="content-card">
            <h3>{language === 'fr' ? 'Téléphones autorisés' : 'Authorized phones'}</h3>
            {!authorizedOverview
              ? <p role="status">{language === 'fr' ? 'Autorisations indisponibles' : 'Authorization data unavailable'}</p>
              : authorizedOverview.phones.length === 0
                ? <p>{language === 'fr' ? 'Aucun téléphone autorisé' : 'No authorized phones'}</p>
                : <ul className="phone-list">{authorizedOverview.phones.map(phone => <li key={phone.link_id}>
                  <div><strong>{phone.phone_name}</strong><small>{new Date(phone.approved_at).toLocaleString(language)}</small></div>
                </li>)}</ul>}
          </section>}
        </div>)}
        {/* Application settings */}
        {activePage === 'Settings' && (
          <SettingsPage
            language={language}
            onLanguageChange={changeLanguage}
            reducedMotion={reducedMotion} onMotionChange={changeMotion}
            onSignOut={dashboardToken ? () => { setDashboardToken(''); setAuthorizationExpired(false); navigate('Dashboard'); } : undefined}
            t={t}
          />
        )}
      </main>
    </div>
  );
}
