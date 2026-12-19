// =============================================================
//  InfiniteDrive - aplicativo para Windows (Electron)
//  Abre o InfiniteDrive numa janela própria, com ícone perto do relógio.
//  Fechar a janela deixa ele rodando (para o Backup do PC continuar);
//  "Sair" no ícone fecha de verdade.
// =============================================================
const { app, BrowserWindow, Tray, Menu, nativeImage, shell, Notification } = require("electron");
const path = require("path");
const net = require("net");
const http = require("http");

const ROOT = path.join(__dirname, "..");
const ICON = path.join(ROOT, "assets", "icon.png");
const START_HIDDEN = process.argv.includes("--hidden"); // aberto junto com o Windows

let win = null;
let tray = null;
let server = null; // o servidor do InfiniteDrive (quando é este app que roda ele)
let url = null;
let quitting = false;

app.setAppUserModelId("com.infinitedrive.app");
// os dados do InfiniteDrive ficam em %APPDATA%\InfiniteDrive (os mesmos do InfiniteDrive.exe);
// os arquivos internos da janela ficam separados, em ...\InfiniteDrive\app
const DATA_DIR = process.env.INFINITEDRIVE_TEST_DATA || path.join(app.getPath("appData"), "InfiniteDrive"); // a variável é só para testes
app.setPath("userData", path.join(DATA_DIR, "app"));

if (!app.requestSingleInstanceLock()) {
  // já está aberto: o outro mostra a janela
  app.quit();
} else {
  app.on("second-instance", () => showWindow());
  app.whenReady().then(start);
}

function portFree(port) {
  return new Promise((resolve) => {
    const probe = net.createServer();
    probe.once("error", () => resolve(false));
    probe.once("listening", () => probe.close(() => resolve(true)));
    probe.listen(port, "127.0.0.1");
  });
}

// já tem um InfiniteDrive (o .exe antigo) rodando nesta porta?
function isInfiniteDrive(port) {
  return new Promise((resolve) => {
    const req = http.get({ host: "127.0.0.1", port, path: "/api/status", timeout: 2000 }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => {
        try {
          resolve("loggedIn" in JSON.parse(body));
        } catch {
          resolve(false);
        }
      });
    });
    req.on("error", () => resolve(false));
    req.on("timeout", () => req.destroy());
  });
}

// roda o servidor do InfiniteDrive dentro deste app
async function startOwnServer(port) {
  process.env.INFINITEDRIVE_APP = "1";
  process.env.INFINITEDRIVE_DATA_DIR = DATA_DIR;
  process.env.INFINITEDRIVE_PUBLIC_DIR = path.join(ROOT, "public");
  process.env.PORT = String(port);
  // no instalador vai o servidor empacotado (com as chaves); no desenvolvimento, o server.js
  const fs = require("fs");
  const bundled = path.join(ROOT, "build", "app-server.js");
  server = require(fs.existsSync(bundled) ? bundled : path.join(ROOT, "server.js"));
  keepAwakeWhileBusy();
  return server.ready;
}

// enquanto o Backup do PC ou um envio estiver rodando, o PC não entra em suspensão
// (a tela pode apagar normalmente)
function keepAwakeWhileBusy() {
  const { powerSaveBlocker } = require("electron");
  let blocker = null;
  setInterval(() => {
    const busy = server && server.isBusy && server.isBusy();
    if (busy && blocker === null) blocker = powerSaveBlocker.start("prevent-app-suspension");
    else if (!busy && blocker !== null) {
      powerSaveBlocker.stop(blocker);
      blocker = null;
    }
    if (tray) tray.setToolTip(busy ? "InfiniteDrive · enviando arquivos..." : "InfiniteDrive");
  }, 15000);
}

// Usando um InfiniteDrive aberto por fora (o .exe portátil)? Se ele fechar,
// este app assume com o próprio servidor, sem a pessoa ver erro.
function watchExternal(port) {
  let misses = 0;
  const timer = setInterval(async () => {
    if (await isInfiniteDrive(port)) {
      misses = 0;
      return;
    }
    if (++misses < 2) return;
    clearInterval(timer);
    try {
      let p = port;
      if (!(await portFree(p))) for (p = 3001; p < 3050 && !(await portFree(p)); p++);
      url = await startOwnServer(p);
      if (win) win.loadURL(url);
    } catch (err) {
      const { dialog } = require("electron");
      dialog.showErrorBox("InfiniteDrive", `O InfiniteDrive parou e não deu para reabrir:\n\n${err.message}`);
    }
  }, 5000);
}

// Na primeira vez que o app abre, já liga o "Iniciar com o Windows"
// (o Backup do PC só roda com o app aberto). Fica gravado que isso já foi
// feito, então se a pessoa desmarcar no menu, o app respeita e não liga de novo.
function enableStartupOnFirstRun() {
  if (!app.isPackaged) return;
  const fs = require("fs");
  const flag = path.join(app.getPath("userData"), "inicio-automatico-configurado");
  if (fs.existsSync(flag)) return;
  try {
    app.setLoginItemSettings({ openAtLogin: true, args: ["--hidden"] });
    fs.mkdirSync(path.dirname(flag), { recursive: true });
    fs.writeFileSync(flag, new Date().toISOString());
  } catch {}
}

async function start() {
  enableStartupOnFirstRun();
  createTray();
  try {
    let port = Number(process.env.INFINITEDRIVE_APP_PORT) || 3000; // a variável é só para testes
    if (!(await portFree(port))) {
      if (await isInfiniteDrive(port)) {
        url = `http://127.0.0.1:${port}`; // usa o que já está aberto
        watchExternal(port);
      } else {
        for (port = 3001; port < 3050 && !(await portFree(port)); port++);
      }
    }
    if (!url) url = await startOwnServer(port);
  } catch (err) {
    const { dialog } = require("electron");
    dialog.showErrorBox("InfiniteDrive", `Não foi possível iniciar o InfiniteDrive:\n\n${err.message}`);
    quitting = true;
    app.quit();
    return;
  }
  createWindow();
  if (!START_HIDDEN) showWindow();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 380,
    minHeight: 500,
    show: false,
    title: "InfiniteDrive",
    icon: ICON,
    backgroundColor: "#0b0e14",
    autoHideMenuBar: true,
    webPreferences: { contextIsolation: true, sandbox: true },
  });
  win.removeMenu();
  win.loadURL(url);

  // para testes: INFINITEDRIVE_SCREENSHOT=arquivo.png salva uma imagem da janela depois de abrir
  if (process.env.INFINITEDRIVE_SCREENSHOT) {
    win.webContents.once("did-finish-load", () =>
      setTimeout(async () => {
        const img = await win.webContents.capturePage();
        require("fs").writeFileSync(process.env.INFINITEDRIVE_SCREENSHOT, img.toPNG());
      }, 2500)
    );
  }

  // links de fora (my.telegram.org, GitHub...) abrem no navegador
  const isLocal = (u) => u.startsWith(url);
  win.webContents.setWindowOpenHandler(({ url: target }) => {
    if (!isLocal(target)) shell.openExternal(target);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e, target) => {
    if (!isLocal(target)) {
      e.preventDefault();
      shell.openExternal(target);
    }
  });

  // fechar a janela só esconde: o InfiniteDrive continua perto do relógio
  let warned = false;
  win.on("close", (e) => {
    if (quitting) return;
    e.preventDefault();
    win.hide();
    if (!warned && Notification.isSupported()) {
      warned = true;
      new Notification({
        title: "O InfiniteDrive continua aberto",
        body: "Ele fica no ícone ☁️ perto do relógio. Para fechar de vez, clique nele e escolha Sair.",
        icon: ICON,
      }).show();
    }
  });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray() {
  const img = nativeImage.createFromPath(ICON).resize({ width: 16, height: 16 });
  tray = new Tray(img);
  tray.setToolTip("InfiniteDrive");
  tray.on("click", showWindow);
  updateTrayMenu();
}

function updateTrayMenu() {
  const startup = app.getLoginItemSettings({ args: ["--hidden"] }).openAtLogin;
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Abrir o InfiniteDrive", click: showWindow },
      { type: "separator" },
      {
        label: "Iniciar com o Windows",
        type: "checkbox",
        checked: startup,
        enabled: app.isPackaged,
        click: (item) => {
          app.setLoginItemSettings({ openAtLogin: item.checked, args: ["--hidden"] });
          updateTrayMenu();
        },
      },
      { type: "separator" },
      { label: "Sair", click: quit },
    ])
  );
}

async function quit() {
  if (quitting) return;
  quitting = true;
  if (tray) tray.setToolTip("InfiniteDrive · salvando backup...");
  if (server && server.shutdown) await Promise.race([server.shutdown(), new Promise((r) => setTimeout(r, 15000))]);
  app.exit(0);
}

app.on("before-quit", (e) => {
  if (!quitting) {
    e.preventDefault();
    quit();
  }
});
app.on("window-all-closed", () => {}); // continua no ícone perto do relógio
