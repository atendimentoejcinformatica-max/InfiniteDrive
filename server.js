// =============================================================
//  InfiniteDrive - nuvem pessoal que guarda seus arquivos no Telegram
//  Servidor local (Node.js + Express + GramJS/MTProto)
// =============================================================
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const express = require("express");
const multer = require("multer");
const bigInt = require("big-integer");
const { TelegramClient, Api } = require("telegram");
const { StringSession } = require("telegram/sessions");
const { CustomFile } = require("telegram/client/uploads");
const { computeCheck } = require("telegram/Password");

// Rodando como InfiniteDrive.exe (Node "single executable")?
let sea = null;
try {
  sea = require("node:sea");
  if (!sea.isSea()) sea = null;
} catch {
  sea = null;
}
const IS_EXE = !!sea;

// Chaves de API embutidas na hora de gerar o .exe (build.js). No código-fonte ficam vazias
// e cada pessoa usa as próprias, criadas em my.telegram.org.
const DEFAULT_API_ID = process.env.INFINITEDRIVE_API_ID || "";
const DEFAULT_API_HASH = process.env.INFINITEDRIVE_API_HASH || "";

// esconde o aviso "ExperimentalWarning" que só confunde quem usa
process.removeAllListeners("warning");
process.on("warning", (w) => {
  if (w.name !== "ExperimentalWarning") console.warn(w.message);
});

const PORT = Number(process.env.PORT) || 3000;
const HOST = "127.0.0.1"; // só aceita conexões do próprio PC
const URL_LOCAL = `http://127.0.0.1:${PORT}`;
// No .exe os dados ficam em %APPDATA%\InfiniteDrive; no código-fonte, na pasta data/
const DATA_DIR = IS_EXE
  ? path.join(process.env.APPDATA || require("os").homedir(), "InfiniteDrive")
  : path.join(__dirname, "data");
const TMP_DIR = path.join(DATA_DIR, "tmp");
const CONFIG_FILE = path.join(DATA_DIR, "config.json");
const DB_FILE = path.join(DATA_DIR, "db.json");
const CHUNK = 512 * 1024; // tamanho de cada pedaço baixado do Telegram

fs.mkdirSync(TMP_DIR, { recursive: true });

// ---------- pequenos utilitários de arquivo JSON ----------
function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJson(file, data) {
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  fs.renameSync(tmp, file);
}

let config = readJson(CONFIG_FILE, {}); // { apiId, apiHash, session }
let db = readJson(DB_FILE, { folders: [], files: [] });
const saveConfig = () => writeJson(CONFIG_FILE, config);
const saveDb = () => {
  writeJson(DB_FILE, db);
  scheduleBackup(); // guarda uma cópia da organização no Telegram
};
const newId = () => crypto.randomBytes(8).toString("hex");

// ---------- Telegram ----------
let client = null; // cliente logado
let me = null; // dados do usuário logado
let pendingLogin = null; // login em andamento

async function createClient(apiId, apiHash, session = "") {
  const c = new TelegramClient(new StringSession(session), Number(apiId), apiHash, {
    connectionRetries: 5,
  });
  c.setLogLevel("error");
  await c.connect();
  return c;
}

async function finishLogin(c) {
  client = c;
  me = await client.getMe();
  config.session = client.session.save();
  saveConfig();
  pendingLogin = null;
  console.log(`✔ Logado como ${me.firstName || ""} (@${me.username || "sem usuário"})`);
  return autoRecover();
}

async function restoreSession() {
  if (!config.apiId || !config.apiHash || !config.session) return;
  try {
    const c = await createClient(config.apiId, config.apiHash, config.session);
    if (await c.checkAuthorization()) {
      client = c;
      me = await client.getMe();
      console.log(`✔ Sessão restaurada: ${me.firstName || ""} (@${me.username || "sem usuário"})`);
      await autoRecover();
    } else {
      console.log("Sessão expirada, faça login novamente.");
    }
  } catch (err) {
    console.error("Não foi possível restaurar a sessão:", err.message);
  }
}

// ---------- Express ----------
const app = express();
app.use(express.json());

// Bloqueia pedidos vindos de outros sites (proteção contra CSRF)
app.use((req, res, next) => {
  const origin = req.headers.origin;
  if (origin && origin !== `http://${req.headers.host}`) {
    return res.status(403).json({ error: "Origem não permitida" });
  }
  next();
});

if (IS_EXE) {
  // no .exe a página vai embutida dentro do próprio arquivo
  const ASSETS = {
    "/": ["index.html", "text/html; charset=utf-8"],
    "/index.html": ["index.html", "text/html; charset=utf-8"],
    "/app.js": ["app.js", "application/javascript; charset=utf-8"],
    "/style.css": ["style.css", "text/css; charset=utf-8"],
  };
  app.get(Object.keys(ASSETS), (req, res) => {
    const [name, type] = ASSETS[req.path];
    res.setHeader("Content-Type", type);
    res.send(sea.getAsset(name, "utf8"));
  });
} else {
  app.use(express.static(path.join(__dirname, "public")));
}

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function requireAuth(req, res, next) {
  if (!client || !me) return res.status(401).json({ error: "Faça login primeiro" });
  next();
}

function userInfo() {
  if (!me) return null;
  return {
    name: [me.firstName, me.lastName].filter(Boolean).join(" "),
    username: me.username || null,
    premium: !!me.premium,
  };
}

// ----- Login -----
app.get("/api/status", (req, res) => {
  res.json({
    loggedIn: !!(client && me),
    user: userInfo(),
    apiId: config.apiId && config.apiId !== DEFAULT_API_ID ? config.apiId : "",
    hasApiHash: !!config.apiHash && config.apiHash !== DEFAULT_API_HASH,
    builtInKeys: !!(DEFAULT_API_ID && DEFAULT_API_HASH),
  });
});

app.post(
  "/api/login/start",
  wrap(async (req, res) => {
    const apiId = String(req.body.apiId || config.apiId || DEFAULT_API_ID).trim();
    const apiHash = String(req.body.apiHash || config.apiHash || DEFAULT_API_HASH).trim();
    let phone = String(req.body.phone || "").replace(/[^\d+]/g, "");
    // Sem código do país? Se parece um número brasileiro (DDD + 8 ou 9 dígitos), coloca o +55
    if (!phone.startsWith("+")) {
      const digits = phone.replace(/^0+/, "");
      phone = /^\d{10,11}$/.test(digits) ? `+55${digits}` : `+${digits}`;
    }
    if (!apiId || !apiHash || !phone) {
      return res.status(400).json({ error: "Preencha API ID, API Hash e telefone" });
    }
    if (pendingLogin) await pendingLogin.client.disconnect().catch(() => {});

    const c = await createClient(apiId, apiHash);
    const result = await c.invoke(
      new Api.auth.SendCode({
        phoneNumber: phone,
        apiId: Number(apiId),
        apiHash,
        settings: new Api.CodeSettings({}),
      })
    );
    config.apiId = apiId;
    config.apiHash = apiHash;
    saveConfig();
    pendingLogin = { client: c, phone, phoneCodeHash: result.phoneCodeHash };
    const info = describeSentCode(result);
    info.where = `Número: ${phone}. ${info.where}`;
    res.json({ ok: true, ...info });
  })
);

// Diz ao usuário por onde o Telegram mandou o código
function describeSentCode(result) {
  const t = result.type || {};
  const kind = t.className || "";
  const len = t.length ? ` de ${t.length} dígitos` : "";
  let where;
  if (kind === "auth.SentCodeTypeApp") {
    where = `Mandamos um código${len} pelo app do Telegram: abra o Telegram no celular (ou em outro aparelho onde você já entra) e veja a conversa "Telegram", com o selo azul.`;
  } else if (kind === "auth.SentCodeTypeSms" || kind === "auth.SentCodeTypeSmsWord" || kind === "auth.SentCodeTypeSmsPhrase") {
    where = `Mandamos um código${len} por SMS.`;
  } else if (kind === "auth.SentCodeTypeEmailCode") {
    where = `Mandamos um código${len} para o seu e-mail de login do Telegram (${t.emailPattern || "veja sua caixa de entrada e o spam"}).`;
  } else if (kind === "auth.SentCodeTypeCall" || kind === "auth.SentCodeTypeFlashCall" || kind === "auth.SentCodeTypeMissedCall") {
    where = "O Telegram vai ligar para o seu número para passar o código.";
  } else if (kind === "auth.SentCodeTypeFragmentSms") {
    where = "Esse número é do Fragment: o código chega pelo site fragment.com.";
  } else if (kind === "auth.SentCodeTypeSetUpEmailRequired") {
    where = "O Telegram está pedindo para configurar um e-mail de login. Abra o app do Telegram no celular e siga as instruções.";
  } else {
    where = "Digite o código que o Telegram enviou para você.";
  }
  const next = result.nextType ? result.nextType.className : "";
  return { where, codeType: kind, canResend: !!next, timeout: result.timeout || 0 };
}

app.post(
  "/api/login/resend",
  wrap(async (req, res) => {
    if (!pendingLogin) return res.status(400).json({ error: "Comece o login novamente" });
    const result = await pendingLogin.client.invoke(
      new Api.auth.ResendCode({ phoneNumber: pendingLogin.phone, phoneCodeHash: pendingLogin.phoneCodeHash })
    );
    pendingLogin.phoneCodeHash = result.phoneCodeHash;
    res.json({ ok: true, ...describeSentCode(result) });
  })
);

app.post(
  "/api/login/code",
  wrap(async (req, res) => {
    if (!pendingLogin) return res.status(400).json({ error: "Comece o login novamente" });
    const code = String(req.body.code || "").replace(/\D/g, "");
    try {
      const result = await pendingLogin.client.invoke(
        new Api.auth.SignIn({
          phoneNumber: pendingLogin.phone,
          phoneCodeHash: pendingLogin.phoneCodeHash,
          phoneCode: code,
        })
      );
      if (result instanceof Api.auth.AuthorizationSignUpRequired) {
        return res.status(400).json({ error: "Este número não tem conta no Telegram" });
      }
      const recovered = await finishLogin(pendingLogin.client);
      res.json({ ok: true, user: userInfo(), recovered });
    } catch (err) {
      if (err.errorMessage === "SESSION_PASSWORD_NEEDED") {
        return res.json({ needPassword: true });
      }
      throw err;
    }
  })
);

app.post(
  "/api/login/password",
  wrap(async (req, res) => {
    if (!pendingLogin) return res.status(400).json({ error: "Comece o login novamente" });
    const c = pendingLogin.client;
    const srp = await c.invoke(new Api.account.GetPassword());
    const check = await computeCheck(srp, String(req.body.password || ""));
    await c.invoke(new Api.auth.CheckPassword({ password: check }));
    const recovered = await finishLogin(c);
    res.json({ ok: true, user: userInfo(), recovered });
  })
);

app.post(
  "/api/logout",
  wrap(async (req, res) => {
    if (client) {
      await flushBackup(); // garante o backup antes de sair
      await client.invoke(new Api.auth.LogOut()).catch(() => {});
      await client.disconnect().catch(() => {});
    }
    client = null;
    me = null;
    delete config.session;
    saveConfig();
    res.json({ ok: true });
  })
);

// =============================================================
//  Backup e recuperação (para sobreviver a uma formatação)
// =============================================================
// 1) Backup: depois de cada mudança, uma cópia de db.json vai para as
//    Mensagens Salvas como "infinitedrive-backup.json" (só a mais recente fica).
// 2) Recuperação: cada arquivo tem uma legenda com a pasta e o nome. Se não
//    houver backup, as pastas são remontadas lendo essas legendas.
const BACKUP_NAME = "infinitedrive-backup.json";
const BACKUP_CAPTION = "☁️ InfiniteDrive · backup automático das suas pastas (não apague esta mensagem)";
const BACKUP_DELAY = 5000;
let backupTimer = null;
let backupRunning = null;

function captionFor(file) {
  return `☁️ InfiniteDrive\n📁 ${folderPath(file.folderId)}\n📄 ${file.name}`;
}

function parseCaption(text) {
  if (!text || !text.includes("InfiniteDrive")) return null;
  const name = /📄 (.+)/.exec(text);
  if (!name) return null;
  const folder = /📁 (.*)/.exec(text);
  return { path: folder ? folder[1].trim() : "/", name: name[1].trim() };
}

const cleanFolderName = (name) => String(name || "").replace(/[\/\\]/g, "-").trim();

function scheduleBackup() {
  if (!client || !me) return;
  clearTimeout(backupTimer);
  backupTimer = setTimeout(() => {
    backupTimer = null;
    runBackup();
  }, BACKUP_DELAY);
}

function runBackup() {
  if (backupRunning) {
    // já tem um backup em andamento: faz outro logo depois
    backupRunning.then(() => scheduleBackup());
    return backupRunning;
  }
  backupRunning = (async () => {
    try {
      const buf = Buffer.from(JSON.stringify({ app: "InfiniteDrive", version: 1, savedAt: Date.now(), db }));
      const msg = await client.sendFile("me", {
        file: new CustomFile(BACKUP_NAME, buf.length, "", buf),
        caption: BACKUP_CAPTION,
        forceDocument: true,
      });
      const old = config.backupMessageId;
      config.backupMessageId = msg.id;
      config.lastBackupAt = Date.now();
      saveConfig();
      if (old && old !== msg.id) await client.deleteMessages("me", [old], { revoke: true }).catch(() => {});
    } catch (err) {
      console.error("Backup no Telegram falhou:", err.message);
    } finally {
      backupRunning = null;
    }
  })();
  return backupRunning;
}

async function flushBackup() {
  if (backupTimer) {
    clearTimeout(backupTimer);
    backupTimer = null;
    await runBackup();
  } else if (backupRunning) {
    await backupRunning;
  }
}

async function findLatestBackup() {
  const found = [];
  if (config.backupMessageId) {
    const [m] = await client.getMessages("me", { ids: [config.backupMessageId] }).catch(() => []);
    if (m) found.push(m);
  }
  const results = await client.getMessages("me", { search: "InfiniteDrive backup", limit: 20 }).catch(() => []);
  found.push(...results);
  return found
    .filter((m) => m && m.media && m.file && m.file.name === BACKUP_NAME)
    .sort((a, b) => b.id - a.id)[0];
}

function ensureFolderPath(pathStr) {
  let parent = null;
  for (const raw of pathStr.split("/").filter(Boolean)) {
    const name = cleanFolderName(raw);
    let f = db.folders.find((x) => x.name === name && (x.parentId || null) === parent);
    if (!f) {
      f = { id: newId(), name, parentId: parent, createdAt: Date.now() };
      db.folders.push(f);
    }
    parent = f.id;
  }
  return parent;
}

// useBackup: restaura o último backup antes de ler as legendas
async function recoverFromTelegram({ useBackup }) {
  let restored = false;
  if (useBackup) {
    const msg = await findLatestBackup();
    if (msg) {
      try {
        const buf = await client.downloadMedia(msg, {});
        const data = JSON.parse(Buffer.from(buf).toString("utf8"));
        if (data && data.db && Array.isArray(data.db.files) && Array.isArray(data.db.folders)) {
          db = data.db;
          db.files.forEach((f) => (f.hasThumb = fs.existsSync(thumbPath(f.id))));
          config.backupMessageId = msg.id;
          saveConfig();
          restored = true;
        }
      } catch (err) {
        console.error("Backup encontrado, mas não deu para ler:", err.message);
      }
    }
  }

  // procura arquivos do InfiniteDrive que ainda não estão na lista
  const known = new Set(db.files.map((f) => f.messageId));
  let added = 0;
  for await (const msg of client.iterMessages("me", { search: "InfiniteDrive" })) {
    if (known.has(msg.id) || !msg.media || !msg.file) continue;
    const info = parseCaption(msg.message);
    if (!info) continue;
    db.files.push({
      id: newId(),
      name: info.name,
      size: Number(String(msg.file.size || 0)),
      mime: msg.file.mimeType || "application/octet-stream",
      folderId: ensureFolderPath(info.path),
      messageId: msg.id,
      createdAt: (msg.date || Date.now() / 1000) * 1000,
    });
    known.add(msg.id);
    added++;
  }

  if (restored || added) saveDb();
  console.log(`↺ Recuperação: backup ${restored ? "restaurado" : "não usado"}, ${added} arquivo(s) encontrado(s) pelas legendas`);
  return { restored, added, files: db.files.length, folders: db.folders.length };
}

// No login: se a lista local está vazia (PC novo/formatado), recupera sozinho
async function autoRecover() {
  if (db.files.length || db.folders.length) return null;
  try {
    return await recoverFromTelegram({ useBackup: true });
  } catch (err) {
    console.error("Recuperação automática falhou:", err.message);
    return null;
  }
}

// Mantém as legendas no Telegram iguais ao nome/pasta atuais
const captionQueue = [];
let captionBusy = false;
function queueCaptions(files) {
  for (const f of files) if (!captionQueue.includes(f.id)) captionQueue.push(f.id);
  runCaptionQueue();
}
async function runCaptionQueue() {
  if (captionBusy) return;
  captionBusy = true;
  while (captionQueue.length && client) {
    const file = db.files.find((f) => f.id === captionQueue.shift());
    if (!file) continue;
    try {
      await client.editMessage("me", { message: file.messageId, text: captionFor(file) });
    } catch (err) {
      if (!String(err.errorMessage || err.message).includes("NOT_MODIFIED")) {
        console.error(`Legenda de "${file.name}" não atualizada:`, err.message);
      }
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  captionBusy = false;
}

app.post(
  "/api/recover",
  requireAuth,
  wrap(async (req, res) => {
    await flushBackup();
    const empty = !db.files.length && !db.folders.length;
    res.json(await recoverFromTelegram({ useBackup: empty }));
  })
);

// Ao fechar a janela do servidor, termina o backup pendente
for (const sig of ["SIGINT", "SIGHUP", "SIGTERM"]) {
  process.on(sig, async () => {
    if (backupTimer && client) {
      console.log("Salvando backup no Telegram antes de sair...");
      await flushBackup().catch(() => {});
    }
    process.exit(0);
  });
}

// ----- Pastas e arquivos -----
const THUMB_DIR = path.join(DATA_DIR, "thumbs");
fs.mkdirSync(THUMB_DIR, { recursive: true });
const thumbPath = (id) => path.join(THUMB_DIR, `${id}.jpg`);
const removeThumb = (id) => fs.promises.unlink(thumbPath(id)).catch(() => {});

function kindOf(file) {
  const m = file.mime || "";
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "doc";
}

function breadcrumbs(folderId) {
  const trail = [];
  let current = db.folders.find((f) => f.id === folderId);
  while (current) {
    trail.unshift({ id: current.id, name: current.name });
    current = db.folders.find((f) => f.id === current.parentId);
  }
  return trail;
}

function folderPath(folderId) {
  return "/" + breadcrumbs(folderId).map((b) => b.name).join("/");
}

function descendantFolderIds(folderId) {
  const ids = [folderId];
  for (let i = 0; i < ids.length; i++) {
    db.folders.filter((f) => f.parentId === ids[i]).forEach((f) => ids.push(f.id));
  }
  return ids;
}

async function deleteMessages(messageIds) {
  for (let i = 0; i < messageIds.length; i += 100) {
    await client.deleteMessages("me", messageIds.slice(i, i + 100), { revoke: true });
  }
}

function stats() {
  const byKind = { image: 0, video: 0, audio: 0, doc: 0 };
  const countByKind = { image: 0, video: 0, audio: 0, doc: 0 };
  for (const f of db.files) {
    byKind[kindOf(f)] += f.size;
    countByKind[kindOf(f)]++;
  }
  return {
    count: db.files.length,
    folders: db.folders.length,
    totalSize: db.files.reduce((sum, f) => sum + f.size, 0),
    byKind,
    countByKind,
    backup: { lastAt: config.lastBackupAt || null, pending: !!(backupTimer || backupRunning) },
  };
}

function withExtras(file) {
  return { ...file, kind: kindOf(file), location: folderPath(file.folderId) };
}

// view: folder (padrão) | recent | favorites | image | video | audio | doc
app.get("/api/list", requireAuth, (req, res) => {
  const folderId = req.query.folder && req.query.folder !== "root" ? req.query.folder : null;
  const view = String(req.query.view || "folder");
  const q = String(req.query.q || "").trim().toLowerCase();

  let folders = [];
  let files;
  if (q) {
    folders = db.folders.filter((f) => f.name.toLowerCase().includes(q));
    files = db.files.filter((f) => f.name.toLowerCase().includes(q));
  } else if (view === "recent") {
    files = [...db.files].sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
  } else if (view === "favorites") {
    folders = db.folders.filter((f) => f.favorite);
    files = db.files.filter((f) => f.favorite);
  } else if (["image", "video", "audio", "doc"].includes(view)) {
    files = db.files.filter((f) => kindOf(f) === view);
  } else {
    folders = db.folders.filter((f) => f.parentId === folderId);
    files = db.files.filter((f) => f.folderId === folderId);
  }

  res.json({
    folderId,
    view,
    path: breadcrumbs(folderId),
    folders: folders.map((f) => ({
      ...f,
      items:
        db.folders.filter((x) => x.parentId === f.id).length +
        db.files.filter((x) => x.folderId === f.id).length,
    })),
    files: files.map(withExtras),
    stats: stats(),
  });
});

app.get("/api/folders", requireAuth, (req, res) => {
  res.json(db.folders.map((f) => ({ id: f.id, name: f.name, parentId: f.parentId })));
});

app.post("/api/folders", requireAuth, (req, res) => {
  const name = cleanFolderName(req.body.name);
  const parentId = req.body.parentId || null;
  if (!name) return res.status(400).json({ error: "Dê um nome para a pasta" });
  if (parentId && !db.folders.some((f) => f.id === parentId)) {
    return res.status(404).json({ error: "Pasta não encontrada" });
  }
  const folder = { id: newId(), name, parentId, createdAt: Date.now() };
  db.folders.push(folder);
  saveDb();
  res.json(folder);
});

// aceita: name, parentId ("root" = raiz), favorite
app.patch("/api/folders/:id", requireAuth, (req, res) => {
  const folder = db.folders.find((f) => f.id === req.params.id);
  if (!folder) return res.status(404).json({ error: "Pasta não encontrada" });
  const before = folderPath(folder.id);
  const name = cleanFolderName(req.body.name);
  if (name) folder.name = name;
  if (typeof req.body.favorite === "boolean") folder.favorite = req.body.favorite;
  if (req.body.parentId !== undefined) {
    const target = req.body.parentId && req.body.parentId !== "root" ? req.body.parentId : null;
    if (target && !db.folders.some((f) => f.id === target)) {
      return res.status(404).json({ error: "Pasta de destino não encontrada" });
    }
    if (target && descendantFolderIds(folder.id).includes(target)) {
      return res.status(400).json({ error: "Não dá para mover uma pasta para dentro dela mesma" });
    }
    folder.parentId = target;
  }
  saveDb();
  if (folderPath(folder.id) !== before) {
    // o caminho mudou: atualiza a legenda de tudo que está dentro
    const ids = new Set(descendantFolderIds(folder.id));
    queueCaptions(db.files.filter((f) => ids.has(f.folderId)));
  }
  res.json(folder);
});

app.delete(
  "/api/folders/:id",
  requireAuth,
  wrap(async (req, res) => {
    if (!db.folders.some((f) => f.id === req.params.id)) {
      return res.status(404).json({ error: "Pasta não encontrada" });
    }
    const ids = new Set(descendantFolderIds(req.params.id));
    const files = db.files.filter((f) => ids.has(f.folderId));
    await deleteMessages(files.map((f) => f.messageId));
    files.forEach((f) => removeThumb(f.id));
    db.files = db.files.filter((f) => !ids.has(f.folderId));
    db.folders = db.folders.filter((f) => !ids.has(f.id));
    saveDb();
    res.json({ ok: true, deletedFiles: files.length });
  })
);

// aceita: name, folderId ("root" = raiz), favorite
app.patch("/api/files/:id", requireAuth, (req, res) => {
  const file = db.files.find((f) => f.id === req.params.id);
  if (!file) return res.status(404).json({ error: "Arquivo não encontrado" });
  const before = captionFor(file);
  const name = String(req.body.name || "").trim();
  if (name) file.name = name;
  if (typeof req.body.favorite === "boolean") file.favorite = req.body.favorite;
  if (req.body.folderId !== undefined) {
    const target = req.body.folderId && req.body.folderId !== "root" ? req.body.folderId : null;
    if (target && !db.folders.some((f) => f.id === target)) {
      return res.status(404).json({ error: "Pasta de destino não encontrada" });
    }
    file.folderId = target;
  }
  saveDb();
  if (captionFor(file) !== before) queueCaptions([file]);
  res.json(withExtras(file));
});

app.delete(
  "/api/files/:id",
  requireAuth,
  wrap(async (req, res) => {
    const file = db.files.find((f) => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: "Arquivo não encontrado" });
    await deleteMessages([file.messageId]);
    removeThumb(file.id);
    db.files = db.files.filter((f) => f.id !== file.id);
    saveDb();
    res.json({ ok: true });
  })
);

// ----- Miniaturas (geradas pelo navegador, guardadas em data/thumbs) -----
app.get("/api/files/:id/thumb", requireAuth, (req, res) => {
  const file = db.files.find((f) => f.id === req.params.id);
  if (!file || !file.hasThumb) return res.status(404).end();
  res.setHeader("Cache-Control", "private, max-age=86400");
  res.sendFile(thumbPath(file.id), (err) => err && !res.headersSent && res.status(404).end());
});

app.post(
  "/api/files/:id/thumb",
  requireAuth,
  express.raw({ type: "image/jpeg", limit: "2mb" }),
  wrap(async (req, res) => {
    const file = db.files.find((f) => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: "Arquivo não encontrado" });
    if (!Buffer.isBuffer(req.body) || req.body.length < 100) {
      return res.status(400).json({ error: "Miniatura inválida" });
    }
    await fs.promises.writeFile(thumbPath(file.id), req.body);
    file.hasThumb = true;
    saveDb();
    res.json({ ok: true });
  })
);

// ----- Upload: navegador -> PC -> Telegram -----
const jobs = new Map(); // progresso do envio ao Telegram
const upload = multer({ dest: TMP_DIR, limits: { fileSize: 4000 * 1024 * 1024 } });

app.get("/api/jobs/:id", requireAuth, (req, res) => {
  res.json(jobs.get(req.params.id) || { progress: 0 });
});

app.post(
  "/api/upload",
  requireAuth,
  upload.single("file"),
  wrap(async (req, res) => {
    if (!req.file) return res.status(400).json({ error: "Nenhum arquivo enviado" });
    const tmpPath = req.file.path;
    const jobId = String(req.query.job || newId());
    try {
      const name = String(req.query.name || req.file.originalname || "arquivo");
      const folderId = req.query.folder && req.query.folder !== "root" ? req.query.folder : null;
      const size = req.file.size;
      const limit = (me.premium ? 4000 : 2000) * 1024 * 1024;
      if (size > limit) {
        return res.status(400).json({
          error: `Arquivo maior que ${me.premium ? "4 GB" : "2 GB"} (limite do Telegram)`,
        });
      }
      if (folderId && !db.folders.some((f) => f.id === folderId)) {
        return res.status(404).json({ error: "Pasta não encontrada" });
      }

      jobs.set(jobId, { progress: 0 });
      const msg = await client.sendFile("me", {
        file: new CustomFile(name, size, tmpPath),
        caption: captionFor({ folderId, name }),
        forceDocument: true,
        workers: 4,
        progressCallback: (p) => {
          const fraction = p > 1 ? p / size : p;
          jobs.set(jobId, { progress: Math.min(1, fraction) });
        },
      });

      const record = {
        id: newId(),
        name,
        size,
        mime: req.file.mimetype || "application/octet-stream",
        folderId,
        messageId: msg.id,
        createdAt: Date.now(),
      };
      db.files.push(record);
      saveDb();
      res.json(withExtras(record));
    } finally {
      fs.promises.unlink(tmpPath).catch(() => {});
      setTimeout(() => jobs.delete(jobId), 60_000);
    }
  })
);

// ----- Download / streaming (com suporte a Range p/ vídeos) -----
app.get(
  "/api/files/:id/stream",
  requireAuth,
  wrap(async (req, res) => {
    const file = db.files.find((f) => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: "Arquivo não encontrado" });

    const [msg] = await client.getMessages("me", { ids: [file.messageId] });
    if (!msg || !msg.media) {
      return res.status(410).json({ error: "A mensagem foi apagada no Telegram" });
    }

    const size = file.size;
    let start = 0;
    let end = size - 1;
    const range = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (range && size > 0) {
      if (range[1] === "" && range[2] !== "") {
        start = Math.max(0, size - Number(range[2]));
      } else {
        start = Number(range[1] || 0);
        if (range[2] !== "") end = Math.min(Number(range[2]), size - 1);
      }
      if (start > end || start >= size) {
        res.setHeader("Content-Range", `bytes */${size}`);
        return res.status(416).end();
      }
      res.status(206);
      res.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
    }

    const disposition = req.query.download ? "attachment" : "inline";
    res.setHeader("Content-Type", file.mime);
    res.setHeader("Accept-Ranges", "bytes");
    res.setHeader("Content-Length", size === 0 ? 0 : end - start + 1);
    res.setHeader(
      "Content-Disposition",
      `${disposition}; filename*=UTF-8''${encodeURIComponent(file.name)}`
    );
    if (size === 0) return res.end();

    let aborted = false;
    res.on("close", () => {
      if (!res.writableFinished) aborted = true;
    });

    // O Telegram exige offsets alinhados; começamos no bloco certo e descartamos o excesso
    const aligned = start - (start % CHUNK);
    let skip = start - aligned;
    let remaining = end - start + 1;

    try {
      for await (const chunk of client.iterDownload({
        file: msg.media,
        offset: bigInt(aligned),
        requestSize: CHUNK,
        fileSize: bigInt(size),
      })) {
        if (aborted) break;
        let buf = chunk;
        if (skip) {
          buf = buf.subarray(skip);
          skip = 0;
        }
        if (buf.length > remaining) buf = buf.subarray(0, remaining);
        remaining -= buf.length;
        if (!res.write(buf)) {
          await new Promise((resolve) => {
            res.once("drain", resolve);
            res.once("close", resolve);
          });
        }
        if (remaining <= 0) break;
      }
    } catch (err) {
      console.error("Erro no download:", err.message);
    }
    res.end();
  })
);

// ----- Erros -----
app.use((err, req, res, next) => {
  console.error(err);
  const known = {
    PHONE_NUMBER_INVALID: "Número de telefone inválido (use o formato +5511999999999)",
    PHONE_CODE_INVALID: "Código incorreto",
    PHONE_CODE_EXPIRED: "O código expirou, peça outro",
    PASSWORD_HASH_INVALID: "Senha de verificação em duas etapas incorreta",
    API_ID_INVALID: "API ID ou API Hash inválidos",
    SEND_CODE_UNAVAILABLE: "O Telegram não deixa reenviar agora. Espere alguns minutos e clique em Voltar para pedir um código novo",
    PHONE_NUMBER_FLOOD: "Muitos pedidos de código para este número. Espere algumas horas e tente de novo",
    PHONE_CODE_EMPTY: "Digite o código",
    FLOOD: "Muitas tentativas. Espere um pouco e tente de novo",
  };
  const code = err.errorMessage || "";
  const msg =
    known[code] ||
    (code.startsWith("FLOOD") ? known.FLOOD : null) ||
    (err.code === "LIMIT_FILE_SIZE" ? "Arquivo grande demais" : null) ||
    err.message ||
    "Erro inesperado";
  if (!res.headersSent) res.status(err.status || 500).json({ error: msg });
  else res.end();
});

function openBrowser() {
  if (process.env.INFINITEDRIVE_NO_BROWSER) return;
  if (process.platform === "win32") require("child_process").exec(`start "" "${URL_LOCAL}"`);
  else if (process.platform === "darwin") require("child_process").exec(`open "${URL_LOCAL}"`);
  else require("child_process").exec(`xdg-open "${URL_LOCAL}"`);
}

function portInUse() {
  return new Promise((resolve) => {
    const probe = require("net").createServer();
    probe.once("error", () => resolve(true));
    probe.once("listening", () => probe.close(() => resolve(false)));
    probe.listen(PORT, HOST);
  });
}

(async function start() {
  process.title = "InfiniteDrive";
  if (await portInUse()) {
    // já tem um InfiniteDrive aberto: só mostra ele no navegador
    console.log("O InfiniteDrive já está aberto. Abrindo o navegador...");
    if (IS_EXE) openBrowser();
    setTimeout(() => process.exit(0), 1500);
    return;
  }
  console.log("☁️  Iniciando o InfiniteDrive...");
  await restoreSession();
  app.listen(PORT, HOST, () => {
    console.log("\n☁️  InfiniteDrive rodando!");
    console.log(`   Abra no navegador: ${URL_LOCAL}`);
    if (IS_EXE) {
      console.log("\n   ⚠️  Não feche esta janela enquanto estiver usando o InfiniteDrive.");
      console.log(`   Seus dados ficam em: ${DATA_DIR}\n`);
      openBrowser();
    } else {
      console.log("");
    }
  });
})();
