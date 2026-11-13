
import { useState } from 'react';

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
  const [dashboardToken, setDashboardToken] = useState('');
  const [overview, setOverview] = useState<Overview>({ token: '', phones: 0, sessions: 0, online: false });
  // Track the currently selected page
  const [activePage, setActivePage] = useState<Page>('Dashboard');

  // Load the saved language preference
  const [language, setLanguage] = useState<Language>(() => {
    try {
      const savedLanguage = localStorage.getItem('walklin-language');

      return savedLanguage === 'fr' ? 'fr' : 'en';
    } catch {
      return 'en';
    }
  });

  // Change language and save the preference
  const changeLanguage = (nextLanguage: Language) => {
    setLanguage(nextLanguage);

    try {
      localStorage.setItem('walklin-language', nextLanguage);
    } catch {
      // Continue if browser storage is unavailable
    }
  };

  // Get the translations for the selected language
  const t = translations[language];

  return (
    <div className="app-layout">
      {/* Sidebar navigation */}
      <Sidebar
        activePage={activePage}
        onNavigate={setActivePage}
        t={t}
      />

      {/* Main application content */}
      <main className="main-content">
        {/* Page title and demo status */}
        <Topbar
          activePage={activePage}
          paired={!!dashboardToken}
          t={t}
        />

        {/* Dashboard overview */}
        {activePage === 'Dashboard' && (
          <DashboardPage
            t={t}
            language={language}
            paired={!!dashboardToken}
            overview={overview.token === dashboardToken ? overview : undefined}
            onPaired={setDashboardToken}
            onOpenLiveSession={() => setActivePage('Live Session')}
          />
        )}

{/* Keep the Live Session mounted to preserve its state */}
<div
  hidden={activePage !== 'Live Session'}
  className="live-session-container"
>
  <LiveSessionPage t={t} language={language} dashboardToken={dashboardToken} onTokenChange={setDashboardToken} onOverview={setOverview} />
</div>

        {/* Application settings */}
        {activePage === 'Settings' && (
          <SettingsPage
            language={language}
            onLanguageChange={changeLanguage}
            t={t}
          />
        )}
      </main>
    </div>
  );
}
