import { ApiError } from './walklinApi';
import type { Language } from '../types/assistant';

export function pairingErrorFeedback(error: unknown, language: Language): string {
  if (!(error instanceof ApiError) || error.status !== 401) return errorFeedback(error, language);
  if (language === 'French') {
    return error.code === 'pairing_code_expired'
      ? 'Le code d’appairage a expiré. Redémarrez le serveur Walklin pour obtenir un nouveau code.'
      : 'Code d’appairage refusé. Saisissez le dernier code à six chiffres affiché par le serveur Walklin.';
  }
  return error.code === 'pairing_code_expired'
    ? 'The pairing code expired. Restart the Walklin backend to get a new code.'
    : 'Pairing code rejected. Enter the latest six-digit code shown by the Walklin backend.';
}

export function errorFeedback(error: unknown, language: Language): string {
  const french = language === 'French';
  const messages: Record<number, [string, string]> = {
    400: ['Invalid or expired approval code.', 'Code invalide ou expiré.'],
    401: ['Authentication expired. Pair your phone again.', 'Authentification expirée. Appairez à nouveau le téléphone.'],
    403: ['Permission denied for this device.', 'Accès refusé pour cet appareil.'],
    404: ['Request or authorization no longer available.', 'Demande ou autorisation indisponible.'],
    409: ['The session or request is no longer available. Refresh and retry.', 'Session ou demande indisponible. Actualisez puis réessayez.'],
    422: ['Check the code and try again.', 'Vérifiez le code puis réessayez.'],
    429: ['Too many attempts. Wait before trying again.', 'Trop de tentatives. Patientez avant de réessayer.'],
    503: ['Backend temporarily unavailable.', 'Serveur temporairement indisponible.'],
  };
  return error instanceof ApiError && messages[error.status] ? messages[error.status][french ? 1 : 0]
    : french ? 'Connexion impossible. Vérifiez la configuration, le réseau et le serveur, puis réessayez.' : 'Unable to connect. Check configuration, network and backend, then retry.';
}
