// =============================================================
//  InfiniteDrive - unidade "Infinite" no Explorador de Arquivos
//
//  O rclone (vai junto no aplicativo) monta o WebDAV do InfiniteDrive (/dav) como uma
//  unidade do Windows (I:, se estiver livre), mostrando 1 PB de tamanho. Abrir, copiar,
//  arrastar e apagar pelo Explorador funciona como num HD; por trás tudo vai para o Telegram.
//
//  Precisa do WinFsp (gratuito, winfsp.dev). Se não estiver instalado, o aplicativo
//  baixa o instalador oficial do GitHub, confere a assinatura digital e abre ele
//  (o Windows pede permissão de administrador uma vez).
// =============================================================
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const crypto = require("crypto");
const { spawn, execFile, execFileSync } = require("child_process");

const TOTAL = "1P"; // tamanho que aparece no Explorador
const PREFERRED = ["I", "Z", "Y", "X", "W", "V", "U", "T", "S", "R", "Q", "P", "O", "N", "M", "L", "K", "J", "H", "G"];

function createDrive({ app, getServer, dataDir, onChange = () => {} }) {
  const settingsFile = path.join(app.getPath("userData"), "unidade.json");
  const cacheDir = path.join(dataDir, "unidade-cache");
  const logFile = path.join(dataDir, "unidade.log");

  let settings = { enabled: false, letter: "I" };
  try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile, "utf8")) };
  } catch {}
  const saveSettings = () => {
    fs.mkdirSync(path.dirname(settingsFile), { recursive: true });
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2));
  };

  let proc = null; // processo do rclone
  let rc = null; // { port, user, pass } para pedir ao rclone que feche direitinho
  let letter = null; // letra montada agora
  let stopping = false;
  let busy = false; // montando ou desmontando
  let lastError = null;

  const state = () => ({
    enabled: settings.enabled,
    mounted: !!(proc && letter),
    letter: letter || settings.letter,
    busy,
    lastError,
    available: !!rcloneExe() && !!(getServer() && getServer().davInfo),
  });
  const changed = () => onChange(state());

  // ---------- ferramentas ----------
  function rcloneExe() {
    const candidates = [
      process.resourcesPath && path.join(process.resourcesPath, "tools", "rclone.exe"),
      path.join(__dirname, "..", "vendor", "rclone.exe"),
    ].filter(Boolean);
    return candidates.find((p) => fs.existsSync(p)) || null;
  }

  function winfspInstalled() {
    const dirs = [];
    try {
      const out = execFileSync("reg", ["query", "HKLM\\SOFTWARE\\WOW6432Node\\WinFsp", "/v", "InstallDir"], {
        encoding: "utf8",
        windowsHide: true,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const m = /InstallDir\s+REG_SZ\s+(.+)/.exec(out);
      if (m) dirs.push(m[1].trim());
    } catch {}
    dirs.push(path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "WinFsp"));
    return dirs.some((d) => fs.existsSync(path.join(d, "bin", "winfsp-x64.dll")));
  }

  // baixa o instalador oficial do WinFsp (GitHub), confere a assinatura e abre
  async function installWinFsp() {
    const res = await fetch("https://api.github.com/repos/winfsp/winfsp/releases/latest", {
      headers: { "User-Agent": "InfiniteDrive", Accept: "application/vnd.github+json" },
    });
    if (!res.ok) throw new Error(`GitHub respondeu ${res.status}`);
    const rel = await res.json();
    const asset = (rel.assets || []).find((a) => /\.msi$/i.test(a.name));
    if (!asset) throw new Error("Instalador do WinFsp não encontrado no GitHub");
    const dl = await fetch(asset.browser_download_url, { headers: { "User-Agent": "InfiniteDrive" } });
    if (!dl.ok) throw new Error(`Download do WinFsp falhou (${dl.status})`);
    const msi = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "winfsp-")), asset.name);
    fs.writeFileSync(msi, Buffer.from(await dl.arrayBuffer()));

    // assinatura digital válida, de quem faz o WinFsp
    const sig = execFileSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", `$s=Get-AuthenticodeSignature -LiteralPath '${msi.replace(/'/g, "''")}'; "$($s.Status)|$($s.SignerCertificate.Subject)"`],
      { encoding: "utf8", windowsHide: true }
    ).trim();
    const [status, subject = ""] = sig.split("|");
    if (status !== "Valid" || !/Navimatics|WinFsp|Bill Zissimopoulos/i.test(subject)) {
      fs.rmSync(path.dirname(msi), { recursive: true, force: true });
      throw new Error(`O instalador baixado não tem a assinatura esperada (${status}). Instale pelo site winfsp.dev.`);
    }

    await new Promise((resolve, reject) => {
      execFile("msiexec.exe", ["/i", msi, "/passive", "/norestart"], { windowsHide: false }, (err) => {
        fs.rmSync(path.dirname(msi), { recursive: true, force: true });
        // 3010 = instalado, pede reiniciar (não precisa para o InfiniteDrive)
        if (err && err.code !== 3010) reject(new Error(err.code === 1602 ? "Instalação cancelada" : `O instalador do WinFsp terminou com erro ${err.code}`));
        else resolve();
      });
    });
    if (!winfspInstalled()) throw new Error("O WinFsp não ficou instalado");
  }

  // ---------- montar ----------
  const driveExists = (l) => fs.existsSync(`${l}:\\`);

  function pickLetter() {
    const order = [settings.letter, ...PREFERRED.filter((l) => l !== settings.letter)];
    return order.find((l) => !driveExists(l)) || null;
  }

  function freePort() {
    return new Promise((resolve, reject) => {
      const s = require("net").createServer();
      s.once("error", reject);
      s.listen(0, "127.0.0.1", () => {
        const { port } = s.address();
        s.close(() => resolve(port));
      });
    });
  }

  async function mount() {
    const server = getServer();
    const exe = rcloneExe();
    if (!exe) throw new Error("rclone não encontrado no aplicativo");
    if (!server || !server.davInfo) throw new Error("A unidade só funciona com o InfiniteDrive aberto por este aplicativo");
    if (!winfspInstalled()) throw new Error("WINFSP_MISSING");
    const l = pickLetter();
    if (!l) throw new Error("Nenhuma letra de unidade livre");

    const dav = server.davInfo();
    const obscured = execFileSync(exe, ["obscure", dav.pass], { encoding: "utf8", windowsHide: true }).trim();
    rc = { port: await freePort(), user: "rc", pass: crypto.randomBytes(16).toString("hex") };
    fs.mkdirSync(cacheDir, { recursive: true });
    const args = [
      "mount", ":webdav:", `${l}:`,
      "--webdav-url", dav.url,
      "--webdav-user", dav.user,
      "--webdav-pass", obscured,
      "--webdav-vendor", "other",
      "--volname", "Infinite",
      "--vfs-disk-space-total-size", TOTAL,
      "--vfs-cache-mode", "full", // abre e grava pelo HD e envia ao Telegram por trás
      "--vfs-cache-max-size", "10G",
      "--vfs-cache-max-age", "24h",
      "--cache-dir", cacheDir,
      "--dir-cache-time", "5s",
      "--attr-timeout", "1s",
      "--timeout", "2h", // arquivo grande demora para chegar no Telegram
      "--transfers", "2",
      "--rc", "--rc-addr", `127.0.0.1:${rc.port}`, "--rc-user", rc.user, "--rc-pass", rc.pass,
      "--log-file", logFile, "--log-level", "NOTICE",
      "--no-console",
    ];
    stopping = false;
    const child = spawn(exe, args, { windowsHide: true, stdio: "ignore" });
    proc = child;
    child.on("exit", (code) => {
      if (proc !== child) return;
      proc = null;
      letter = null;
      if (!stopping) {
        lastError = `A unidade fechou sozinha (código ${code}). Veja ${logFile}`;
        console.error(lastError);
      }
      changed();
    });

    // espera a letra aparecer no Windows
    for (let i = 0; i < 60; i++) {
      if (!proc) throw new Error(`O rclone não conseguiu montar a unidade. Veja ${logFile}`);
      if (driveExists(l)) {
        letter = l;
        settings.letter = l;
        saveSettings();
        lastError = null;
        return l;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    await unmount();
    throw new Error("A unidade demorou demais para aparecer");
  }

  function rcCall(cmd) {
    return new Promise((resolve) => {
      if (!rc) return resolve(null);
      const req = http.request(
        {
          host: "127.0.0.1",
          port: rc.port,
          path: `/${cmd}`,
          method: "POST",
          auth: `${rc.user}:${rc.pass}`,
          headers: { "Content-Type": "application/json" },
          timeout: 5000,
        },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => {
            try {
              resolve(JSON.parse(body));
            } catch {
              resolve(null);
            }
          });
        }
      );
      req.on("error", () => resolve(null));
      req.on("timeout", () => req.destroy());
      req.end("{}");
    });
  }

  // envios que ainda estão no HD esperando ir para o Telegram
  async function pendingUploads() {
    const s = await rcCall("vfs/stats");
    const d = s && s.diskCache;
    return d ? (d.uploadsInProgress || 0) + (d.uploadsQueued || 0) : 0;
  }

  async function unmount({ waitUploadsMs = 0 } = {}) {
    if (!proc) return;
    const child = proc;
    stopping = true;
    // dá um tempo para terminar de enviar (o que sobrar continua na próxima vez que montar)
    const until = Date.now() + waitUploadsMs;
    while (Date.now() < until && (await pendingUploads()) > 0) await new Promise((r) => setTimeout(r, 1000));
    await rcCall("core/quit");
    for (let i = 0; i < 20 && proc === child; i++) await new Promise((r) => setTimeout(r, 250));
    if (proc === child) {
      try {
        child.kill();
      } catch {}
    }
    proc = null;
    letter = null;
    rc = null;
  }

  // ---------- liga/desliga e acompanha o login ----------
  async function sync() {
    if (busy) return;
    const server = getServer();
    const loggedIn = !!(server && server.isLoggedIn && server.isLoggedIn());
    const want = settings.enabled && loggedIn;
    if (want === !!proc) return;
    busy = true;
    changed();
    try {
      if (want) await mount();
      else await unmount({ waitUploadsMs: 10000 });
    } catch (err) {
      lastError = err.message;
      if (err.message === "WINFSP_MISSING") {
        settings.enabled = false;
        saveSettings();
      }
      console.error("Unidade Infinite:", err.message);
    } finally {
      busy = false;
      changed();
    }
  }

  const timer = setInterval(sync, 10000);

  return {
    state,
    rcloneExe,
    winfspInstalled,
    installWinFsp,
    pendingUploads,
    async setEnabled(on) {
      settings.enabled = on;
      saveSettings();
      lastError = null;
      await sync();
      return state();
    },
    start: sync,
    async stop(opts) {
      clearInterval(timer);
      await unmount(opts);
    },
    open() {
      if (letter) require("electron").shell.openPath(`${letter}:\\`);
    },
  };
}

module.exports = { createDrive };
