'use strict';

/**
 * n8n desktop — Electron wrapper for a local n8n instance.
 *
 * Security posture:
 * - contextIsolation on, nodeIntegration off, sandbox on;
 * - the session lives in a persistent partition, so it survives restarts;
 * - the automatic sign-in happens here, in the main process: the password is
 *   never injected into a page. A hostile page therefore cannot read it;
 * - anything outside the configured n8n origin opens in the system browser.
 */

const { app, BrowserWindow, Menu, session, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const BASE_URL = process.env.N8N_DESKTOP_URL || 'http://localhost:5678';
const CREDENTIALS =
  process.env.N8N_DESKTOP_CREDENTIALS ||
  path.join(os.homedir(), '.n8n', 'owner-credentials.txt');
const PARTITION = process.env.N8N_DESKTOP_PARTITION || 'persist:n8n-desktop';
const AUTO_LOGIN = process.env.N8N_DESKTOP_AUTO_LOGIN !== '0';
const SELF_TEST = process.argv.includes('--self-test');

let mainWindow = null;
let loginTried = false;

const offlinePage = (reason) => {
  const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>n8n</title>
<style>
  html,body{height:100%;margin:0;background:#1a1b21;color:#e6e6e9;
    font:15px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;
    display:flex;align-items:center;justify-content:center}
  .box{max-width:34rem;padding:2rem;text-align:center}
  h1{font-size:1.35rem;margin:0 0 .75rem;color:#ff6d5a}
  pre{background:#26272f;border-radius:6px;padding:.9rem;text-align:left}
  .hint{color:#9a9aa5;font-size:.9rem;margin-top:1.25rem}
</style></head><body><div class="box">
  <h1>n8n ne répond pas</h1>
  <p>Impossible de joindre <code>${BASE_URL}</code>.</p>
  <pre>systemctl --user start n8n</pre>
  <p class="hint">La fenêtre réessaie automatiquement toutes les 5 secondes.<br>
  Détail : ${String(reason).replace(/[<>&]/g, '')}</p>
</div></body></html>`;
  return 'data:text/html;charset=utf-8,' + encodeURIComponent(html);
};

function sameOrigin(target) {
  try {
    return new URL(target).origin === new URL(BASE_URL).origin;
  } catch {
    return false;
  }
}

function readCredentials() {
  const email = process.env.N8N_DESKTOP_EMAIL;
  const password = process.env.N8N_DESKTOP_PASSWORD;
  if (email && password) return { email, password };
  try {
    let foundEmail;
    let foundPassword;
    for (const line of fs.readFileSync(CREDENTIALS, 'utf8').split(/\r?\n/)) {
      const separator = line.indexOf(':');
      if (separator < 0) continue;
      const key = line.slice(0, separator).trim().toLowerCase();
      const value = line.slice(separator + 1).trim();
      if (key === 'email') foundEmail = value;
      else if (key === 'mot de passe' || key === 'password') foundPassword = value;
    }
    return { email: foundEmail, password: foundPassword };
  } catch {
    return {};
  }
}

function parseSetCookie(header) {
  const [pair, ...attributes] = header.split(';').map((part) => part.trim());
  const separator = pair.indexOf('=');
  if (separator < 0) return null;
  const cookie = {
    url: BASE_URL,
    name: pair.slice(0, separator),
    value: pair.slice(separator + 1),
    httpOnly: true,
    secure: false,
  };
  for (const attribute of attributes) {
    const [rawKey, rawValue = ''] = attribute.split('=');
    switch (rawKey.toLowerCase()) {
      case 'path':
        cookie.path = rawValue;
        break;
      case 'domain':
        cookie.domain = rawValue;
        break;
      case 'max-age':
        cookie.expirationDate = Math.floor(Date.now() / 1000) + Number(rawValue);
        break;
      case 'secure':
        cookie.secure = true;
        break;
      case 'httponly':
        cookie.httpOnly = true;
        break;
      default:
        break;
    }
  }
  return cookie;
}

async function autoLogin() {
  const { email, password } = readCredentials();
  if (!email || !password) {
    console.error('n8n-desktop: no local credentials, manual sign-in required');
    return false;
  }
  let response;
  try {
    response = await fetch(new URL('/rest/login', BASE_URL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ emailOrLdapLoginId: email, password, rememberMe: true }),
    });
  } catch (error) {
    console.error('n8n-desktop: sign-in request failed (' + error.name + ')');
    return false;
  }
  if (!response.ok) {
    console.error('n8n-desktop: sign-in refused (' + response.status + ')');
    return false;
  }
  const headers =
    typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : [response.headers.get('set-cookie')];
  const store = session.fromPartition(PARTITION);
  for (const header of headers.filter(Boolean)) {
    const cookie = parseSetCookie(header);
    if (!cookie) continue;
    try {
      await store.cookies.set(cookie);
    } catch (error) {
      console.error('n8n-desktop: cookie refused (' + error.message + ')');
    }
  }
  console.log('n8n-desktop: automatic sign-in done');
  return true;
}

async function maybeAutoLogin(contents) {
  if (!AUTO_LOGIN || loginTried) return;
  try {
    const currentPath = String(await contents.executeJavaScript('location.pathname'));
    if (!currentPath.replace(/\/$/, '').endsWith('/signin')) return;
    loginTried = true;
    if (await autoLogin()) await contents.loadURL(BASE_URL);
  } catch {
    /* the page may be navigating; the next event tries again */
  }
}

function selfTest(contents) {
  contents
    .executeJavaScript(
      `JSON.stringify({
        title: document.title,
        path: location.pathname,
        bodyLen: document.body ? document.body.innerHTML.length : -1,
        signinForm: !!document.querySelector('input[type="email"], input[name="email"]')
      })`,
    )
    .then((result) => {
      console.log('SELF-TEST:', result);
      app.exit(0);
    })
    .catch((error) => {
      console.error('SELF-TEST ERROR:', error.message);
      app.exit(2);
    });
}

function buildMenu() {
  const send = (role) => () => {
    if (mainWindow) mainWindow.webContents[role]();
  };
  return Menu.buildFromTemplate([
    {
      label: 'n8n',
      submenu: [
        { role: 'quit', accelerator: 'CmdOrCtrl+Q' },
      ],
    },
    {
      label: 'Affichage',
      submenu: [
        { label: 'Recharger', accelerator: 'CmdOrCtrl+R', click: send('reload') },
        {
          label: 'Vider le cache et recharger',
          accelerator: 'CmdOrCtrl+Shift+R',
          click: () => mainWindow && mainWindow.webContents.reloadIgnoringCache(),
        },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { role: 'togglefullscreen' },
      ],
    },
  ]);
}

function createWindow() {
  const store = session.fromPartition(PARTITION);
  store.on('will-download', (_event, item) => {
    if (!item.getSavePath()) {
      item.setSavePath(path.join(app.getPath('downloads'), item.getFilename()));
    }
  });

  mainWindow = new BrowserWindow({
    width: 1440,
    height: 920,
    title: 'n8n',
    backgroundColor: '#1a1b21',
    icon: path.join(__dirname, 'build', 'icon.png'),
    webPreferences: {
      partition: PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });

  const contents = mainWindow.webContents;

  contents.setWindowOpenHandler(({ url }) => {
    if (sameOrigin(url)) return { action: 'allow' };
    shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });

  contents.on('will-navigate', (event, url) => {
    if (sameOrigin(url)) return;
    event.preventDefault();
    shell.openExternal(url).catch(() => {});
  });

  const onNavigate = () => maybeAutoLogin(contents);
  contents.on('did-finish-load', () => {
    onNavigate();
    if (SELF_TEST) setTimeout(() => selfTest(contents), 3000);
  });
  contents.on('did-navigate-in-page', onNavigate);

  let retry = null;
  contents.on('did-fail-load', (_event, code, description, url, isMainFrame) => {
    if (!isMainFrame || !url.startsWith('http')) return;
    if (retry) return;
    mainWindow.loadURL(offlinePage(description));
    retry = setInterval(() => {
      if (!mainWindow) return clearInterval(retry);
      mainWindow.loadURL(BASE_URL);
      clearInterval(retry);
      retry = null;
    }, 5000);
  });

  mainWindow.loadURL(BASE_URL);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(buildMenu());
    createWindow();
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
