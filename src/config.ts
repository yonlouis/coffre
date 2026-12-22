/**
 * config.ts — réglages publics de l'appli.
 *
 * L'identifiant client Google n'est PAS un secret : il est visible par
 * n'importe qui dans le code d'une appli web. Ce qui protège ton compte,
 * c'est que Google n'accepte la connexion que depuis les adresses déclarées
 * dans la console (https://yonlouis.github.io et localhost pour le dev).
 */
export const GOOGLE_CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID ?? "";

/**
 * drive.file : Coffre ne voit QUE les fichiers qu'il a créés ou importés,
 * jamais le reste de ton Drive.
 */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive.file";

/** Dossier créé dans « Mon Drive » pour ranger les bases. */
export const DRIVE_FOLDER = "Coffre";

/**
 * Rappels : autorisation Google la plus étroite possible. Coffre peut créer SON agenda
 * « Coffre » et gérer les événements qui s'y trouvent, sans voir ni toucher tes autres agendas.
 */
export const CALENDAR_SCOPE = "https://www.googleapis.com/auth/calendar.app.created";
