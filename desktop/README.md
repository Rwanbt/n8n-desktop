# n8n desktop

Fenêtre desktop pour une instance n8n locale : pas de navigateur, pas de barre
d'adresse, une session persistante et une reconnexion automatique.

C'est l'équivalent Electron de l'app GTK utilisée sur cette machine : même
comportement, mais **Linux, Windows et macOS**.

## Ce que fait l'app

| Fonction | Détail |
| --- | --- |
| Fenêtre dédiée | ouvre `http://localhost:5678` (`N8N_DESKTOP_URL` pour changer) |
| Session persistante | partition Electron `persist:n8n-desktop` : cookies gardés entre deux ouvertures |
| Reconnexion automatique | si n8n affiche `/signin`, l'app se connecte seule avec les identifiants locaux |
| Liens externes | ouverts dans le navigateur système, jamais dans la fenêtre n8n |
| Téléchargements | enregistrés dans le dossier Téléchargements |
| Hors ligne | page d'erreur avec nouvelle tentative toutes les 5 secondes |

## Sécurité

- `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true` ;
- l'authentification est faite **dans le processus principal**, le mot de passe
  n'est jamais injecté dans une page web — une page hostile ne peut pas le lire ;
- seules les URL de l'origine n8n configurée restent dans l'app ; le reste part
  vers le navigateur système ;
- les identifiants sont lus dans `~/.n8n/owner-credentials.txt` (droits `600`) ;
  on peut aussi utiliser `N8N_DESKTOP_EMAIL` / `N8N_DESKTOP_PASSWORD`.

## Lancer depuis les sources

```bash
cd desktop
npm install
npm start          # ou: npm run self-test
```

Variables reconnues :

| Variable | Défaut |
| --- | --- |
| `N8N_DESKTOP_URL` | `http://localhost:5678` |
| `N8N_DESKTOP_CREDENTIALS` | `~/.n8n/owner-credentials.txt` |
| `N8N_DESKTOP_EMAIL` / `N8N_DESKTOP_PASSWORD` | — (prioritaires sur le fichier) |
| `N8N_DESKTOP_AUTO_LOGIN` | `1` (`0` pour désactiver) |
| `N8N_DESKTOP_PARTITION` | `persist:n8n-desktop` |

## Construire les paquets

```bash
npm run dist          # paquet de l'OS courant
npm run dist:linux    # AppImage + deb
npm run dist:win      # installateur NSIS
npm run dist:mac      # dmg
```

Les artefacts sortent dans `desktop/release/`. La CI du dépôt les construit sur
les trois systèmes (`.github/workflows/fork-desktop.yml`).

## Note Linux (Ubuntu récent)

Si Chromium refuse de démarrer (`The SUID sandbox helper binary was found, but
is not configured correctly`) alors que les namespaces utilisateur sont
restreints par AppArmor, lancer avec :

```bash
electron --no-sandbox .
```

C'est un réglage système ; le paquet installé fonctionne sans sur les systèmes
où le sandbox Chromium est autorisé.
