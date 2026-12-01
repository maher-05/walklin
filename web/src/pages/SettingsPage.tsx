
import type {
  Language,
  translations,
} from '../constants/translations';

type Translation = typeof translations.en | typeof translations.fr;

type SettingsPageProps = {
  language: Language;
  onLanguageChange: (language: Language) => void;
  t: Translation;
  reducedMotion: boolean;
  onMotionChange: (value: boolean) => void;
  onSignOut?: () => void;
};

export default function SettingsPage({
  language,
  onLanguageChange,
  t, reducedMotion, onMotionChange, onSignOut,
}: SettingsPageProps) {
  return (
    <div className="page-stack">
      <section className="content-card">
        <h3>{language === 'fr' ? 'Langue' : 'Language'}</h3>

        <div className="settings-group">
          <label htmlFor="dashboard-language">
            {t.preferredLanguage}
          </label>

          <select
            id="dashboard-language"
            value={language}
            onChange={(event) =>
              onLanguageChange(event.target.value as Language)
            }
          >
            <option value="en">English</option>
            <option value="fr">Français</option>
          </select>

          <p>{t.savedLocally}</p>
        </div>

        <button
          className="secondary-button reset-button"
          onClick={() => onLanguageChange('en')}
        >
          {t.reset}
        </button>
      </section>

      <section className="content-card">
        <p className="eyebrow">{t.privacy.toUpperCase()}</p>
        <h3>{language === 'fr' ? 'Connexion et confidentialité' : 'Connection and privacy'}</h3>
        <label><input type="checkbox" checked={reducedMotion} onChange={event => onMotionChange(event.target.checked)} /> {language === 'fr' ? 'Réduire les animations' : 'Reduce motion'}</label>
        <p>{language === 'fr' ? 'Vérifiez le serveur, le Wi-Fi et l’autorisation du téléphone. Après actualisation, demandez de nouveau l\u2019acc\u00e8s au t\u00e9l\u00e9phone.' : 'Check the backend, Wi-Fi and phone approval. After refresh, request access from a phone again.'}</p>
        <p>{t.privacyDesc}</p>
        {onSignOut ? <button type="button" className="secondary-button" onClick={onSignOut}>
          {language === 'fr' ? 'Déconnecter ce navigateur' : 'Sign out of this browser'}
        </button> : null}
      </section>
    </div>
  );
}
