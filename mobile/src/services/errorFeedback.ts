import { ApiError } from './walklinApi';
import type { Language } from '../types/assistant';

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
