/** clipboard.ts — copie avec effacement automatique. */
import { toast } from "./ui/dom";

export const CLIPBOARD_SECONDS = 20;
let timer: number | undefined;
let pending = false;

export async function copySecret(value: string, label: string) {
  if (!value) return toast(`${label} vide`);
  try {
    await navigator.clipboard.writeText(value);
  } catch {
    return toast("Copie refusée par le navigateur");
  }
  pending = true;
  toast(`${label} copié — effacé dans ${CLIPBOARD_SECONDS} s`);
  clearTimeout(timer);
  timer = window.setTimeout(clear, CLIPBOARD_SECONDS * 1000);
}

/**
 * Vide le presse-papiers. Si l'onglet est en arrière-plan, le navigateur
 * refuse : on réessaie dès que tu reviens sur l'appli (voir main.ts).
 */
export async function clear() {
  if (!pending) return;
  try {
    await navigator.clipboard.writeText("");
    pending = false;
  } catch { /* refusé pour l'instant : on retentera au retour sur la page */ }
}
export const clipboardPending = () => pending;
