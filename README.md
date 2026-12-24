# 🔐 Coffre

Gestionnaire de mots de passe personnel, compatible KeePass (`.kdbx`).
Le même fichier s'ouvre dans Coffre, KeePassXC et Keepass2Android.

- **Tout se passe sur ton appareil** : le déchiffrement se fait dans l'appli, le fichier ne passe par aucun serveur.
- **Crypto éprouvée** : format et chiffrement via [kdbxweb](https://github.com/keeweb/kdbxweb) (la bibliothèque de KeeWeb), Argon2id via [hash-wasm](https://github.com/Daninet/hash-wasm). Aucune crypto maison.
- **Appli installable (PWA)** sur PC et Android, et elle fonctionne hors ligne.

## Fonctions (v3.8)

- Ouvrir ou créer une base `.kdbx` (Argon2id 64 Mio, 4 passes)
- Lister, rechercher, ajouter, modifier ; suppression vers la corbeille de la base
- Historique des modifications de chaque entrée (comme KeePass)
- Générateur de mots de passe sans biais, indicateur de force
- Copie avec effacement du presse-papiers après 20 s
- Verrouillage manuel et automatique (5 min d'inactivité), sans perdre les modifs non enregistrées
- Ctrl/Cmd + S pour enregistrer
- Sur Chrome et Edge (PC) : le fichier est réécrit directement ; ailleurs, il est téléchargé

### Synchro Google Drive (v2)

- Base créée dans un dossier `Coffre` de ton Drive, ou fichier existant importé
- Envoi automatique 1,5 s après chaque modification, vérification des changements faits ailleurs toutes les minutes et au retour sur l'appli
- **Fusion automatique** si la base a changé sur un autre appareil (Coffre ou Keepass2Android) : chaque entrée garde sa version la plus récente, l'autre reste dans l'historique
- **Hors ligne** : copie chiffrée gardée sur l'appareil, modifications envoyées au retour du réseau
- Accès Drive minimal (`drive.file`) : Coffre ne voit que ses propres fichiers
- Connexion Google par simple redirection : aucun script Google chargé dans l'appli, jeton gardé en mémoire uniquement (1 h)

### Déverrouillage par empreinte (v3)

- Empreinte digitale, visage ou code du téléphone, via une passkey propre à Coffre (WebAuthn + extension PRF)
- Proposé après la création ou l'ouverture d'une base ; activable/désactivable avec le bouton 👆 de la barre d'outils
- Stocké sur l'appareil : uniquement l'empreinte SHA-256 du mot de passe maître, **chiffrée** (AES-256-GCM) avec une clé que seul le capteur biométrique peut régénérer. Jamais le mot de passe lui-même.
- Mot de passe maître complet redemandé tous les 14 jours
- **Sur PC, au choix** : l'empreinte **du téléphone** (la passkey Coffre de l'Android, via QR code puis notification ; Bluetooth du PC + Internet nécessaires) ou Windows Hello
- Android : nécessite le « Gestionnaire de mots de passe Google » comme gestionnaire de passkeys. Windows Hello : Windows à jour (février 2026 ou plus récent).

### Documents partout (v3.8)

- Les abonnements, crédits et tuiles de notes acceptent aussi des documents (photo ou PDF) : contrat de prêt, facture, devis…
- Pastilles cliquables sur les cartes et tuiles pour ouvrir le document directement ; dans un éditeur, un clic sur le nom l'ouvre aussi
- Même stockage que les pièces jointes des fiches : chiffré, synchronisé, hors ligne

### Notes et rappels (v3.7)

- Onglet « Notes » : des tuiles (note, définition, tâche) avec titre et texte ; une tâche se coche directement sur la tuile ; filtres Tout / Tâches / Définitions / Notes
- Rappel sur une tuile : raccourcis (ce soir 19 h, demain 9 h, dans une semaine) ou date au choix → événement dans un agenda Google « Coffre » créé par l'appli, avec notification à l'heure dite sur le téléphone (via Google Agenda)
- Le rappel contient un lien `…/coffre/#tuile=…` : il ouvre Coffre, et la tuile s'affiche dès la base déverrouillée
- Ce qui part chez Google : le titre de la tuile, l'heure et le lien — jamais le texte
- Autorisation la plus étroite possible : `calendar.app.created` (Coffre ne voit et ne touche que son propre agenda), demandée une seule fois au premier rappel
- Prérequis Google Cloud : activer l'API Google Calendar dans le projet et ajouter ce scope dans « Accès aux données » de l'écran de consentement

### Abonnements & crédits (v3.6)

- Onglet « Abonnements » à côté de « Mots de passe » : un bloc par abonnement, crédit ou autre dépense récurrente
- Pour chacun : montant, mensuel ou annuel, prochain prélèvement (facultatif), dernière échéance pour un crédit
- En haut, le total par mois (et par an) ; par type, le sous-total ; sur chaque bloc, la prochaine date et, pour un crédit, le reste à payer
- Rangés chiffrés dans la base (groupe « Abonnements » repéré par une donnée cachée), synchronisés par Drive, invisibles dans la liste des mots de passe

### Pièces jointes chiffrées (v3.5)

- « Ajouter un fichier » dans l'éditeur : photo (appareil photo du téléphone) ou PDF — passeport, carte Vitale, permis…
- Chiffrés dans la base comme le reste, synchronisés par Drive, disponibles hors ligne ; format KeePass standard (lisibles dans KeePassXC / KeePassDX)
- Les photos lourdes sont réduites à 2400 px en JPEG (une photo de 1,8 Mo passe à ~600 Ko) ; 20 Mo maximum par fichier
- Dans le détail : un clic sur le fichier l'affiche (images) ou propose de le télécharger (le fichier téléchargé n'est plus chiffré)

### Double authentification (v3.4)

- Champ « Double authentification » dans l'éditeur : scanne le QR code d'un site (caméra, capture d'écran choisie ou collée avec Ctrl+V) ou tape la clé secrète
- Le code à 6 chiffres s'affiche dans le détail de l'entrée et se renouvelle toutes les 30 s ; un clic le copie (aussi dans le menu clic droit)
- Calcul local (RFC 6238), sans réseau ; la clé est stockée chiffrée dans le champ `otp`, comme KeePassXC et KeePassDX
- Le bouton « Ouvrir l'URL » a été retiré (l'adresse reste cliquable dans le détail)

### Vérification des fuites (v3.3)

- Bouton 🛡 de la barre d'outils : compare tes mots de passe à ceux apparus dans des piratages connus (Have I Been Pwned, Pwned Passwords)
- **Ton mot de passe ne quitte jamais l'appareil** : seuls les 5 premiers caractères de son empreinte SHA-1 sont envoyés, avec remplissage aléatoire de la réponse ; la comparaison se fait localement
- Lancée uniquement à la demande, jamais automatiquement
- Pour chaque entrée touchée : « Changer » ouvre l'éditeur avec le générateur

### Hors ligne

- L'appli elle-même fonctionne sans réseau (PWA) une fois ouverte une première fois sur l'appareil
- Chaque base déjà ouverte sur l'appareil reste accessible hors ligne (copie chiffrée), avec le mot de passe maître ou l'empreinte de l'appareil
- Les modifications faites hors ligne sont envoyées et fusionnées au retour du réseau
- L'empreinte du téléphone pour le PC demande Internet : hors ligne, le PC propose le mot de passe maître (ou Windows Hello s'il est activé)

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

## Configuration Google (une fois)

L'identifiant client OAuth est lu dans `.env.production` (variable `VITE_GOOGLE_CLIENT_ID`). Ce n'est pas un secret : Google n'accepte la connexion que depuis les adresses déclarées dans la console Google Cloud.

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
| `src/storage.ts` | Fichiers locaux (sans synchro) |
| `src/google-auth.ts` | Connexion Google par redirection (OAuth 2.0) |
| `src/drive.ts` | Client minimal de l'API Google Drive v3 |
| `src/sync.ts` | Moteur de synchro : comparaison, fusion, envoi, mode hors ligne |
| `src/cache.ts` | Copie locale chiffrée (IndexedDB) et bases récentes |
| `src/quick-unlock.ts` | Déverrouillage par empreinte (WebAuthn PRF + AES-GCM) |
| `src/calendar.ts` | Rappels : agenda « Coffre » et événements Google Agenda |
| `src/budget.ts` | Calculs des abonnements (coût mensuel, échéances, reste à payer) |
| `src/totp.ts` | Codes de double authentification (TOTP) |
| `src/qr.ts` | Lecture de QR code (caméra ou image), sur l'appareil |
| `src/breach.ts` | Vérification des fuites (Have I Been Pwned, k-anonymat) |
| `src/config.ts` | Identifiant client Google (public) et portée Drive |
| `src/clipboard.ts` | Copie et effacement automatique |
| `src/ui/dom.ts` | Utilitaires d'interface (jamais de `innerHTML` avec des données) |
| `src/main.ts` | Écrans et interactions |
| `vite.config.ts` | Build, PWA et politique de sécurité (CSP) |

## Sécurité : ce qui est en place

- **CSP stricte** : l'appli ne peut charger aucun script externe et ne peut contacter que l'API Google Drive et le service de vérification des fuites (qui ne reçoit que 5 caractères d'empreinte).
- **Aucune bibliothèque chargée depuis un CDN** : tout est inclus au build, avec des versions figées dans `package-lock.json`.
- **Le service worker ne met en cache que l'appli**, jamais tes bases.
- **Données affichées uniquement en texte** (`textContent`) : un titre piégé ne peut pas exécuter de code.
- **Mots de passe protégés en mémoire** (`ProtectedValue`) et déchiffrés seulement à la demande.
- **`.gitignore`** bloque les fichiers `.kdbx` et les fichiers clés, pour ne jamais les pousser par erreur.

Limites connues : pas de remplissage automatique (choix volontaire), pas de fichier clé ni de groupes dans l'interface pour l'instant (une base qui en contient s'ouvre et reste intacte).
