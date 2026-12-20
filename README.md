# 🔐 Coffre

Gestionnaire de mots de passe personnel, compatible KeePass (`.kdbx`).
Le même fichier s'ouvre dans Coffre, KeePassXC et Keepass2Android.

- **Tout se passe sur ton appareil** : le déchiffrement se fait dans l'appli, le fichier ne passe par aucun serveur.
- **Crypto éprouvée** : format et chiffrement via [kdbxweb](https://github.com/keeweb/kdbxweb) (la bibliothèque de KeeWeb), Argon2id via [hash-wasm](https://github.com/Daninet/hash-wasm). Aucune crypto maison.
- **Appli installable (PWA)** sur PC et Android, et elle fonctionne hors ligne.

## Fonctions (v1.2)

- Ouvrir ou créer une base `.kdbx` (Argon2id 64 Mio, 4 passes)
- Lister, rechercher, ajouter, modifier ; suppression vers la corbeille de la base
- Historique des modifications de chaque entrée (comme KeePass)
- Générateur de mots de passe sans biais, indicateur de force
- Copie avec effacement du presse-papiers après 20 s
- Verrouillage manuel et automatique (5 min d'inactivité), sans perdre les modifs non enregistrées
- Ctrl/Cmd + S pour enregistrer
- Sur Chrome et Edge (PC) : le fichier est réécrit directement ; ailleurs, il est téléchargé

**Prévu** : synchro directe avec Google Drive et fusion automatique (V2).

## Mise en ligne sur GitHub Pages (une seule fois)

1. Crée un dépôt sur GitHub, par exemple `coffre`. Il peut être **privé** si ton offre GitHub le permet pour Pages ; sinon public : le code ne contient aucun secret.
2. Active l'**authentification à deux facteurs** sur ton compte GitHub. Qui contrôle le dépôt contrôle l'appli.
3. Pousse le projet :
   ```bash
   git init
   git add .
   git commit -m "Coffre v1.1"
   git branch -M main
   git remote add origin https://github.com/<ton-pseudo>/coffre.git
   git push -u origin main
   ```
4. Sur GitHub, va dans **Settings → Pages → Build and deployment → Source** et choisis **GitHub Actions**.
5. Attends que l'action « Déploiement » passe au vert (onglet **Actions**). L'appli est en ligne à `https://<ton-pseudo>.github.io/coffre/`.

À chaque `git push` ensuite, les tests sont relancés puis l'appli est mise à jour. Les appareils voient alors un bandeau « Nouvelle version disponible » : rien ne s'installe sans ton clic.

## Installer l'appli

- **PC (Chrome/Edge)** : ouvre l'adresse, puis clique sur l'icône « Installer » dans la barre d'adresse.
- **Android (Chrome)** : ouvre l'adresse, menu ⋮ → **Ajouter à l'écran d'accueil** → Installer.

## Développer

```bash
npm install
npm run dev        # serveur local avec rechargement
npm test           # tests unitaires (vault, générateur)
npm run build      # version de production dans dist/
npm run preview    # sert dist/ pour tester la PWA
```

## Organisation du code

| Fichier | Rôle |
|---|---|
| `src/vault.ts` | La base : ouvrir, créer, lire, modifier, fusionner. Seul fichier qui touche à kdbxweb. |
| `src/generator.ts` | Générateur de mots de passe et estimation de force |
| `src/storage.ts` | Où vit le fichier (interface `Store`). La V2 y ajoutera `DriveStore`. |
| `src/clipboard.ts` | Copie et effacement automatique |
| `src/ui/dom.ts` | Utilitaires d'interface (jamais de `innerHTML` avec des données) |
| `src/main.ts` | Écrans et interactions |
| `vite.config.ts` | Build, PWA et politique de sécurité (CSP) |

## Sécurité : ce qui est en place

- **CSP stricte** : l'appli ne peut charger ni contacter aucun autre site (seul Google Drive sera autorisé en V2).
- **Aucune bibliothèque chargée depuis un CDN** : tout est inclus au build, avec des versions figées dans `package-lock.json`.
- **Le service worker ne met en cache que l'appli**, jamais tes bases.
- **Données affichées uniquement en texte** (`textContent`) : un titre piégé ne peut pas exécuter de code.
- **Mots de passe protégés en mémoire** (`ProtectedValue`) et déchiffrés seulement à la demande.
- **`.gitignore`** bloque les fichiers `.kdbx` et les fichiers clés, pour ne jamais les pousser par erreur.

Limites connues : pas de remplissage automatique (choix volontaire), pas de fichier clé ni de groupes dans l'interface pour l'instant (une base qui en contient s'ouvre et reste intacte).
