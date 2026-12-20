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
// Rodando dentro do aplicativo (electron/main.js)? Aí quem abre a janela e fecha é o app.
const IS_APP = !!process.env.INFINITEDRIVE_APP;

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
const DATA_DIR =
  process.env.INFINITEDRIVE_DATA_DIR ||
  (IS_EXE ? path.join(process.env.APPDATA || require("os").homedir(), "InfiniteDrive") : path.join(__dirname, "data"));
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

// ----- Unidade "Infinite" no Explorador de Arquivos (WebDAV em /dav) -----
// Vem antes do express.json: o WebDAV recebe o arquivo cru, mesmo que seja um .json.
// O usuário e a senha são criados na primeira vez e ficam no config.json.
function davCredentials() {
  if (!config.dav || !config.dav.pass) {
    config.dav = { user: "infinite", pass: crypto.randomBytes(24).toString("hex") };
    saveConfig();
  }
  return config.dav;
}
app.use(
  "/dav",
  require("./webdav")({
    getDb: () => db,
    getClient: () => client,
    isLoggedIn: () => !!(client && me),
    getCredentials: davCredentials,
    live: (x) => live(x),
    newId: () => newId(),
    saveDb: () => saveDb(),
    trashItems: (o) => trashItems(o),
    queueCaptions: (f) => queueCaptions(f),
    sendToTelegram: (o) => sendToTelegram(o),
    sendFileContent: (req, res, file, opts) => sendFileContent(req, res, file, opts),
    descendantFolderIds: (id) => descendantFolderIds(id),
    cleanFolderName: (n) => cleanFolderName(n),
    mimeOf: (n) => mimeOf(n),
    msgIdsOf: (f) => msgIdsOf(f),
    thumbPath: (id) => thumbPath(id),
    TMP_DIR,
  })
);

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
  app.use(express.static(process.env.INFINITEDRIVE_PUBLIC_DIR || path.join(__dirname, "public")));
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
    pcb.stopRequested = true; // para o Backup do PC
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

// part: índice da parte (0, 1, 2...) quando o arquivo foi dividido
function captionFor(file, part) {
  const base = `☁️ InfiniteDrive\n📁 ${folderPath(file.folderId)}\n📄 ${file.name}`;
  return file.parts && part != null ? `${base}\n🧩 Parte ${part + 1}/${file.parts.length}` : base;
}

function parseCaption(text) {
  if (!text || !text.includes("InfiniteDrive")) return null;
  const name = /📄 (.+)/.exec(text);
  if (!name) return null;
  const folder = /📁 (.*)/.exec(text);
  const part = /🧩 Parte (\d+)\/(\d+)/.exec(text);
  return {
    path: folder ? folder[1].trim() : "/",
    name: name[1].trim(),
    part: part ? Number(part[1]) - 1 : null,
    total: part ? Number(part[2]) : null,
  };
}

// todas as mensagens de um arquivo (mais de uma quando ele foi dividido em partes)
// (arquivo vazio, criado pela unidade do Explorador, não tem mensagem: o Telegram não aceita 0 bytes)
const msgIdsOf = (f) => (f.parts ? f.parts.map((p) => p.messageId) : f.messageId ? [f.messageId] : []);

// =============================================================
//  Arquivos grandes: o Telegram aceita até 2 GB por arquivo. Acima disso,
//  o InfiniteDrive envia em partes (sem copiar o arquivo) e junta no download.
// =============================================================
const PART_BYTES = Number(process.env.INFINITEDRIVE_PART_BYTES) || 1990 * 1024 * 1024;
const UPLOAD_CHUNK = 512 * 1024;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// envia um pedaço [offset, offset+length) do arquivo direto do disco
async function uploadRange(filePath, offset, length, name, onProgress) {
  const { readBigIntFromBuffer, generateRandomBytes } = require("telegram/Helpers");
  const fileId = readBigIntFromBuffer(generateRandomBytes(8), true, true);
  const total = Math.ceil(length / UPLOAD_CHUNK);
  const fh = await fs.promises.open(filePath, "r");
  let next = 0;
  let done = 0;
  try {
    const worker = async () => {
      while (next < total) {
        const i = next++;
        const len = Math.min(UPLOAD_CHUNK, length - i * UPLOAD_CHUNK);
        const bytes = Buffer.alloc(len);
        await fh.read(bytes, 0, len, offset + i * UPLOAD_CHUNK);
        for (let attempt = 0; ; attempt++) {
          try {
            await client.invoke(new Api.upload.SaveBigFilePart({ fileId, filePart: i, fileTotalParts: total, bytes }));
            break;
          } catch (err) {
            if (err.seconds) await sleep(err.seconds * 1000);
            else if (attempt < 3) await sleep(1000);
            else throw err;
          }
        }
        onProgress(++done / total);
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  } finally {
    await fh.close();
  }
  return new Api.InputFileBig({ id: fileId, parts: total, name });
}

// envia um arquivo do disco; devolve { messageId, parts? }
async function sendToTelegram({ filePath, size, name, folderId, onProgress = () => {} }) {
  if (size <= PART_BYTES) {
    const msg = await client.sendFile("me", {
      file: new CustomFile(name, size, filePath),
      caption: captionFor({ folderId, name }),
      forceDocument: true,
      workers: 4,
      progressCallback: (p) => onProgress(Math.min(1, p > 1 ? p / size : p)),
    });
    return { messageId: msg.id };
  }
  // partes do mesmo tamanho (múltiplo de 512 KB)
  const count = Math.ceil(size / PART_BYTES);
  const pieceSize = Math.ceil(size / count / UPLOAD_CHUNK) * UPLOAD_CHUNK;
  const fake = { folderId, name, parts: new Array(count) };
  const parts = [];
  try {
    for (let i = 0; i < count; i++) {
      const offset = i * pieceSize;
      const length = Math.min(pieceSize, size - offset);
      const partName = `${name}.${String(i + 1).padStart(3, "0")}`;
      const input = await uploadRange(filePath, offset, length, partName, (p) => onProgress((offset + p * length) / size));
      const msg = await client.sendFile("me", {
        file: input,
        caption: captionFor(fake, i),
        forceDocument: true,
        fileSize: length,
        attributes: [new Api.DocumentAttributeFilename({ fileName: partName })],
      });
      parts.push({ messageId: msg.id, size: length });
    }
  } catch (err) {
    // não deixa partes soltas no Telegram
    await deleteMessages(parts.map((p) => p.messageId)).catch(() => {});
    throw err;
  }
  return { messageId: parts[0].messageId, parts };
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
    let f = db.folders.find((x) => x.name === name && (x.parentId || null) === parent && !x.trashedAt);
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

  // o backup pode ser um pouco antigo: tira da lista o que já foi apagado do Telegram
  const missing = await dropMissingFiles();

  // procura arquivos do InfiniteDrive que ainda não estão na lista
  const known = new Set(db.files.flatMap(msgIdsOf));
  let added = 0;
  const groups = new Map(); // arquivos divididos em partes: junta as partes
  for await (const msg of client.iterMessages("me", { search: "InfiniteDrive" })) {
    if (known.has(msg.id) || !msg.media || !msg.file) continue;
    const info = parseCaption(msg.message);
    if (!info) continue;
    if (info.total) {
      const key = `${info.path}\n${info.name}\n${info.total}`;
      if (!groups.has(key)) groups.set(key, { info, parts: [], date: msg.date });
      groups.get(key).parts[info.part] = { messageId: msg.id, size: Number(String(msg.file.size || 0)) };
      continue;
    }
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
  for (const { info, parts, date } of groups.values()) {
    if (parts.length !== info.total || parts.some((p) => !p)) continue; // falta parte: não dá para montar
    db.files.push({
      id: newId(),
      name: info.name,
      size: parts.reduce((s, p) => s + p.size, 0),
      mime: mimeOf(info.name),
      folderId: ensureFolderPath(info.path),
      messageId: parts[0].messageId,
      parts,
      createdAt: (date || Date.now() / 1000) * 1000,
    });
    added++;
  }

  if (restored || added || missing) saveDb();
  console.log(`↺ Recuperação: backup ${restored ? "restaurado" : "não usado"}, ${added} arquivo(s) encontrado(s) pelas legendas${missing ? `, ${missing} já apagado(s) do Telegram` : ""}`);
  return { restored, added, files: db.files.length, folders: db.folders.length };
}

// confere no Telegram quais mensagens ainda existem e tira da lista as que sumiram
async function dropMissingFiles() {
  const ids = db.files.flatMap(msgIdsOf);
  const alive = new Set();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const msgs = await client.getMessages("me", { ids: chunk });
    msgs.forEach((m) => m && m.media && alive.add(m.id));
  }
  const ok = (f) => msgIdsOf(f).every((id) => alive.has(id));
  const gone = db.files.filter((f) => !ok(f));
  if (!gone.length) return 0;
  db.files = db.files.filter(ok);
  // pastas que ficaram vazias por causa disso também saem
  const touched = new Set();
  for (const f of gone) {
    let id = f.folderId;
    while (id) {
      touched.add(id);
      id = db.folders.find((x) => x.id === id)?.parentId;
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const folder of db.folders) {
      if (!touched.has(folder.id)) continue;
      const hasChild = db.files.some((x) => x.folderId === folder.id) || db.folders.some((x) => x.parentId === folder.id);
      if (!hasChild) {
        db.folders = db.folders.filter((x) => x.id !== folder.id);
        changed = true;
        break;
      }
    }
  }
  return gone.length;
}

// No login: se é uma instalação nova (PC novo/formatado), recupera sozinho.
// Uma nuvem que a pessoa esvaziou de propósito não conta.
const FRESH_INSTALL = !fs.existsSync(DB_FILE);
let autoRecoverDone = false;
async function autoRecover() {
  if (!FRESH_INSTALL || autoRecoverDone || db.files.length || db.folders.length) return null;
  autoRecoverDone = true;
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
    const ids = msgIdsOf(file);
    for (let i = 0; i < ids.length; i++) {
      try {
        await client.editMessage("me", { message: ids[i], text: captionFor(file, file.parts ? i : undefined) });
      } catch (err) {
        if (!String(err.errorMessage || err.message).includes("NOT_MODIFIED")) {
          console.error(`Legenda de "${file.name}" não atualizada:`, err.message);
        }
      }
      await new Promise((r) => setTimeout(r, 300));
    }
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

// Ao fechar, termina o backup pendente
async function shutdown() {
  pcb.stopRequested = true;
  if (backupTimer && client) {
    console.log("Salvando backup no Telegram antes de sair...");
    await flushBackup().catch(() => {});
  }
}
if (!IS_APP) {
  for (const sig of ["SIGINT", "SIGHUP", "SIGTERM"]) {
    process.on(sig, async () => {
      await shutdown();
      process.exit(0);
    });
  }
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

// ----- Lixeira -----
// Excluir manda para a lixeira (o arquivo continua no Telegram). Só "Excluir para sempre",
// "Esvaziar lixeira" ou o prazo de 30 dias apagam a mensagem no Telegram.
const TRASH_DAYS = 30;
const TRASH_MS = TRASH_DAYS * 24 * 3600 * 1000;
const live = (x) => !x.trashedAt;

function liveFolderExists(id) {
  return db.folders.some((f) => f.id === id && live(f));
}

// move arquivos e pastas (com tudo dentro) para a lixeira, num "lote" que se restaura junto
function trashItems({ fileIds = [], folderIds = [] }) {
  const now = Date.now();
  let count = 0;
  const batches = [];
  const mark = (x, top, batch) => {
    if (top) batches.push(batch);
    if (x.trashedAt) return;
    x.trashedAt = now;
    x.trashBatch = batch;
    if (top) x.trashTop = true;
    count++;
  };
  for (const id of folderIds) {
    const folder = db.folders.find((f) => f.id === id && live(f));
    if (!folder) continue;
    const batch = newId();
    const ids = descendantFolderIds(folder.id);
    db.folders.filter((f) => ids.includes(f.id)).forEach((f) => mark(f, f.id === folder.id, batch));
    db.files.filter((f) => ids.includes(f.folderId)).forEach((f) => mark(f, false, batch));
  }
  for (const id of fileIds) {
    const file = db.files.find((f) => f.id === id && live(f));
    if (file) mark(file, true, newId());
  }
  saveDb();
  return { trashed: count, batches };
}

function restoreBatches(batches) {
  const set = new Set(batches);
  const moved = [];
  for (const list of [db.folders, db.files]) {
    for (const x of list) {
      if (!set.has(x.trashBatch)) continue;
      if (x.trashTop) {
        // a pasta de origem não existe mais (ou está na lixeira)? volta para a raiz
        const parentKey = list === db.files ? "folderId" : "parentId";
        if (x[parentKey] && !liveFolderExists(x[parentKey]) && !set.has(db.folders.find((f) => f.id === x[parentKey])?.trashBatch)) {
          x[parentKey] = null;
          moved.push(x);
        }
      }
      delete x.trashedAt;
      delete x.trashBatch;
      delete x.trashTop;
    }
  }
  // atualiza a legenda dos arquivos que mudaram de lugar
  const movedFolders = new Set(moved.filter((x) => db.folders.includes(x)).flatMap((f) => descendantFolderIds(f.id)));
  queueCaptions(db.files.filter((f) => moved.includes(f) || movedFolders.has(f.folderId)));
  saveDb();
}

async function purgeBatches(batches) {
  const set = new Set(batches);
  const files = db.files.filter((f) => set.has(f.trashBatch));
  await deleteMessages(files.flatMap(msgIdsOf));
  files.forEach((f) => removeThumb(f.id));
  db.files = db.files.filter((f) => !set.has(f.trashBatch));
  db.folders = db.folders.filter((f) => !set.has(f.trashBatch));
  saveDb();
  return files.length;
}

async function purgeExpired() {
  if (!client || !me) return;
  const limit = Date.now() - TRASH_MS;
  const old = new Set(
    [...db.files, ...db.folders].filter((x) => x.trashTop && x.trashedAt < limit).map((x) => x.trashBatch)
  );
  if (!old.size) return;
  try {
    const n = await purgeBatches([...old]);
    console.log(`🗑️  Lixeira: ${n} arquivo(s) com mais de ${TRASH_DAYS} dias apagado(s) de vez`);
  } catch (err) {
    console.error("Limpeza da lixeira falhou:", err.message);
  }
}
setInterval(purgeExpired, 3600 * 1000);

function stats() {
  const byKind = { image: 0, video: 0, audio: 0, doc: 0 };
  const countByKind = { image: 0, video: 0, audio: 0, doc: 0 };
  const files = db.files.filter(live);
  for (const f of files) {
    byKind[kindOf(f)] += f.size;
    countByKind[kindOf(f)]++;
  }
  const trashed = db.files.filter((f) => !live(f));
  return {
    count: files.length,
    folders: db.folders.filter(live).length,
    totalSize: files.reduce((sum, f) => sum + f.size, 0),
    byKind,
    countByKind,
    trash: {
      count: [...db.files, ...db.folders].filter((x) => x.trashTop).length,
      size: trashed.reduce((sum, f) => sum + f.size, 0),
    },
    backup: { lastAt: config.lastBackupAt || null, pending: !!(backupTimer || backupRunning) },
  };
}

function withExtras(file) {
  const extra = { ...file, kind: kindOf(file), location: folderPath(file.folderId) };
  if (file.trashedAt) extra.expiresAt = file.trashedAt + TRASH_MS;
  return extra;
}

// view: folder (padrão) | recent | favorites | image | video | audio | doc | trash
app.get("/api/list", requireAuth, (req, res) => {
  const folderId = req.query.folder && req.query.folder !== "root" ? req.query.folder : null;
  const view = String(req.query.view || "folder");
  const q = String(req.query.q || "").trim().toLowerCase();
  const liveFolders = db.folders.filter(live);
  const liveFiles = db.files.filter(live);

  let folders = [];
  let files;
  if (view === "trash") {
    folders = db.folders.filter((f) => f.trashTop);
    files = db.files.filter((f) => f.trashTop);
  } else if (q) {
    folders = liveFolders.filter((f) => f.name.toLowerCase().includes(q));
    files = liveFiles.filter((f) => f.name.toLowerCase().includes(q));
  } else if (view === "recent") {
    files = [...liveFiles].sort((a, b) => b.createdAt - a.createdAt).slice(0, 60);
  } else if (view === "favorites") {
    folders = liveFolders.filter((f) => f.favorite);
    files = liveFiles.filter((f) => f.favorite);
  } else if (["image", "video", "audio", "doc"].includes(view)) {
    files = liveFiles.filter((f) => kindOf(f) === view);
  } else {
    folders = liveFolders.filter((f) => f.parentId === folderId);
    files = liveFiles.filter((f) => f.folderId === folderId);
  }

  res.json({
    folderId,
    view,
    path: breadcrumbs(folderId),
    folders: folders.map((f) => {
      const inside = (x) => (view === "trash" ? x.trashBatch === f.trashBatch : live(x));
      return {
        ...f,
        items:
          db.folders.filter((x) => x.parentId === f.id && inside(x)).length +
          db.files.filter((x) => x.folderId === f.id && inside(x)).length,
        expiresAt: f.trashedAt ? f.trashedAt + TRASH_MS : undefined,
      };
    }),
    files: files.map(withExtras),
    stats: stats(),
    trashDays: TRASH_DAYS,
  });
});

app.get("/api/folders", requireAuth, (req, res) => {
  res.json(db.folders.filter(live).map((f) => ({ id: f.id, name: f.name, parentId: f.parentId })));
});

app.post("/api/folders", requireAuth, (req, res) => {
  const name = cleanFolderName(req.body.name);
  const parentId = req.body.parentId || null;
  if (!name) return res.status(400).json({ error: "Dê um nome para a pasta" });
  if (parentId && !liveFolderExists(parentId)) {
    return res.status(404).json({ error: "Pasta não encontrada" });
  }
  const folder = { id: newId(), name, parentId, createdAt: Date.now() };
  db.folders.push(folder);
  saveDb();
  res.json(folder);
});

// aceita: name, parentId ("root" = raiz), favorite
app.patch("/api/folders/:id", requireAuth, (req, res) => {
  const folder = db.folders.find((f) => f.id === req.params.id && live(f));
  if (!folder) return res.status(404).json({ error: "Pasta não encontrada" });
  const before = folderPath(folder.id);
  const name = cleanFolderName(req.body.name);
  if (name) folder.name = name;
  if (typeof req.body.favorite === "boolean") folder.favorite = req.body.favorite;
  if (req.body.parentId !== undefined) {
    const target = req.body.parentId && req.body.parentId !== "root" ? req.body.parentId : null;
    if (target && !liveFolderExists(target)) {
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

// excluir = mandar para a lixeira
app.delete("/api/folders/:id", requireAuth, (req, res) => {
  if (!liveFolderExists(req.params.id)) return res.status(404).json({ error: "Pasta não encontrada" });
  res.json({ ok: true, ...trashItems({ folderIds: [req.params.id] }) });
});

// aceita: name, folderId ("root" = raiz), favorite
app.patch("/api/files/:id", requireAuth, (req, res) => {
  const file = db.files.find((f) => f.id === req.params.id && live(f));
  if (!file) return res.status(404).json({ error: "Arquivo não encontrado" });
  const before = captionFor(file);
  const name = String(req.body.name || "").trim();
  if (name) file.name = name;
  if (typeof req.body.favorite === "boolean") file.favorite = req.body.favorite;
  if (req.body.folderId !== undefined) {
    const target = req.body.folderId && req.body.folderId !== "root" ? req.body.folderId : null;
    if (target && !liveFolderExists(target)) {
      return res.status(404).json({ error: "Pasta de destino não encontrada" });
    }
    file.folderId = target;
  }
  saveDb();
  if (captionFor(file) !== before) queueCaptions([file]);
  res.json(withExtras(file));
});

app.delete("/api/files/:id", requireAuth, (req, res) => {
  if (!db.files.some((f) => f.id === req.params.id && live(f))) {
    return res.status(404).json({ error: "Arquivo não encontrado" });
  }
  res.json({ ok: true, ...trashItems({ fileIds: [req.params.id] }) });
});

// lixeira: restaurar, apagar de vez e esvaziar. Recebem { batches: [...] }
app.post("/api/trash/restore", requireAuth, (req, res) => {
  const batches = Array.isArray(req.body.batches) ? req.body.batches.map(String) : [];
  restoreBatches(batches);
  res.json({ ok: true });
});

app.post(
  "/api/trash/purge",
  requireAuth,
  wrap(async (req, res) => {
    const batches = Array.isArray(req.body.batches) ? req.body.batches.map(String) : [];
    res.json({ ok: true, deletedFiles: await purgeBatches(batches) });
  })
);

app.post(
  "/api/trash/empty",
  requireAuth,
  wrap(async (req, res) => {
    const all = [...new Set([...db.files, ...db.folders].filter((x) => x.trashBatch).map((x) => x.trashBatch))];
    res.json({ ok: true, deletedFiles: await purgeBatches(all) });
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
const upload = multer({ dest: TMP_DIR });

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
      if (folderId && !liveFolderExists(folderId)) {
        return res.status(404).json({ error: "Pasta não encontrada" });
      }

      jobs.set(jobId, { progress: 0 });
      const sent = await sendToTelegram({
        filePath: tmpPath,
        size,
        name,
        folderId,
        onProgress: (p) => jobs.set(jobId, { progress: p }),
      });

      const record = {
        id: newId(),
        name,
        size,
        mime: req.file.mimetype || "application/octet-stream",
        folderId,
        ...sent,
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

// =============================================================
//  Backup do PC: envia sozinho as pastas da pessoa (Área de Trabalho, Documentos...)
//  para "Backup do PC/<pasta>" na nuvem. Só arquivos novos ou alterados.
//  Versões antigas de um arquivo alterado vão para a lixeira (30 dias).
//  Arquivos apagados do PC continuam na nuvem.
// =============================================================
const PCB_FILE = path.join(DATA_DIR, "pcbackup.json");
const PCB_ROOT = "Backup do PC";
const PCB_LIBS = [
  { key: "desktop", label: "Área de Trabalho", icon: "🖥️", special: "Desktop" },
  { key: "documents", label: "Documentos", icon: "📄", special: "MyDocuments" },
  { key: "pictures", label: "Imagens", icon: "🖼️", special: "MyPictures" },
  { key: "music", label: "Músicas", icon: "🎵", special: "MyMusic" },
  { key: "videos", label: "Vídeos", icon: "🎬", special: "MyVideos" },
  { key: "downloads", label: "Downloads", icon: "⬇️", special: null },
];
const PCB_INTERVALS = [15, 60, 360, 1440]; // minutos
const SKIP_NAMES = new Set(["desktop.ini", "thumbs.db", ".ds_store", "node_modules", "$recycle.bin", "system volume information"]);
const SKIP_EXT = /\.(tmp|crdownload|part|partial|download|lnk|url)$/i;
const MIME = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", bmp: "image/bmp", heic: "image/heic",
  mp4: "video/mp4", mkv: "video/x-matroska", mov: "video/quicktime", avi: "video/x-msvideo", webm: "video/webm", wmv: "video/x-ms-wmv",
  mp3: "audio/mpeg", wav: "audio/wav", ogg: "audio/ogg", m4a: "audio/mp4", flac: "audio/flac", aac: "audio/aac",
  pdf: "application/pdf", txt: "text/plain", zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const mimeOf = (name) => MIME[path.extname(name).slice(1).toLowerCase()] || "application/octet-stream";

let pcbState = readJson(PCB_FILE, { files: {} }); // { files: { caminho: { size, mtimeMs, fileId } } }
const savePcbState = () => writeJson(PCB_FILE, pcbState);
const pcbConfig = () => ({ enabled: false, libraries: [], intervalMin: 60, ...(config.pcBackup || {}) });

const pcb = {
  running: false,
  stopRequested: false,
  phase: "", // "scan" | "upload"
  current: "",
  done: 0,
  total: 0,
  bytesDone: 0,
  bytesTotal: 0,
  currentProgress: 0,
  lastRunAt: null,
  lastResult: null, // { uploaded, updated, skipped, failed, finishedAt, stopped }
  lastError: null,
};

// descobre onde ficam as pastas no Windows (pode estar no OneDrive, em outro disco...)
let libPaths = null;
function resolveLibPaths() {
  if (libPaths) return libPaths;
  const home = require("os").homedir();
  const fallback = { desktop: "Desktop", documents: "Documents", pictures: "Pictures", music: "Music", videos: "Videos", downloads: "Downloads" };
  libPaths = Object.fromEntries(Object.entries(fallback).map(([k, v]) => [k, path.join(home, v)]));
  if (process.platform === "win32") {
    try {
      const script = [
        "$o=@{}",
        ...PCB_LIBS.filter((l) => l.special).map((l) => `$o['${l.key}']=[Environment]::GetFolderPath('${l.special}')`),
        "$d=(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders' -ErrorAction SilentlyContinue).'{374DE290-123F-4565-9164-39C4925E467B}'",
        "if($d){$o['downloads']=[Environment]::ExpandEnvironmentVariables($d)}",
        "$o|ConvertTo-Json -Compress",
      ].join(";");
      const out = require("child_process").execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
        encoding: "utf8",
        windowsHide: true,
        timeout: 15000,
      });
      for (const [k, v] of Object.entries(JSON.parse(out))) if (v) libPaths[k] = v;
    } catch (err) {
      console.error("Não consegui ler as pastas do Windows, usando o padrão:", err.message);
    }
  }
  // para testes: INFINITEDRIVE_LIB_DOWNLOADS=C:\pasta\de\teste
  for (const l of PCB_LIBS) {
    const override = process.env[`INFINITEDRIVE_LIB_${l.key.toUpperCase()}`];
    if (override) libPaths[l.key] = override;
  }
  return libPaths;
}

// lista todos os arquivos de uma pasta (com subpastas), pulando atalhos e arquivos temporários
async function walk(dir, out = [], rel = "") {
  let entries;
  try {
    entries = await fs.promises.readdir(dir, { withFileTypes: true });
  } catch {
    return out; // sem permissão: pula
  }
  for (const e of entries) {
    const lower = e.name.toLowerCase();
    if (e.isSymbolicLink() || SKIP_NAMES.has(lower) || e.name.startsWith(".") || e.name.startsWith("~$")) continue;
    const full = path.join(dir, e.name);
    const relPath = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) await walk(full, out, relPath);
    else if (e.isFile() && !SKIP_EXT.test(e.name)) {
      try {
        const st = await fs.promises.stat(full);
        out.push({ full, rel: relPath, name: e.name, size: st.size, mtimeMs: Math.floor(st.mtimeMs) });
      } catch {}
    }
  }
  return out;
}


// o que ainda falta enviar (novo ou alterado)
async function pcbPending(libKeys) {
  const paths = resolveLibPaths();
  const list = [];
  let tooBig = 0;
  let total = 0;
  for (const key of libKeys) {
    const lib = PCB_LIBS.find((l) => l.key === key);
    if (!lib || !paths[key] || !fs.existsSync(paths[key])) continue;
    for (const f of await walk(paths[key])) {
      if (f.size === 0) continue;
      total++;
      const prev = pcbState.files[f.full];
      if (prev && prev.size === f.size && prev.mtimeMs === f.mtimeMs) continue;
      list.push({ ...f, lib, prev });
    }
  }
  return { list, tooBig, total };
}

async function runPcBackup(reason = "auto") {
  const cfg = pcbConfig();
  if (pcb.running || !client || !me || !cfg.libraries.length) return;
  Object.assign(pcb, { running: true, stopRequested: false, phase: "scan", current: "", done: 0, total: 0, bytesDone: 0, bytesTotal: 0, currentProgress: 0, lastError: null });
  pcb.lastRunAt = Date.now();
  const result = { uploaded: 0, updated: 0, skipped: 0, failed: 0, stopped: false };
  try {
    const { list, tooBig } = await pcbPending(cfg.libraries);
    result.skipped = tooBig;
    pcb.phase = "upload";
    pcb.total = list.length;
    pcb.bytesTotal = list.reduce((s, f) => s + f.size, 0);
    if (list.length) console.log(`💻 Backup do PC (${reason}): ${list.length} arquivo(s) para enviar`);
    for (const f of list) {
      if (pcb.stopRequested || !client) {
        result.stopped = true;
        break;
      }
      pcb.current = `${f.lib.label}/${f.rel}`;
      pcb.currentProgress = 0;
      try {
        // confere de novo: o arquivo pode ter sumido ou mudado durante o backup
        const st = await fs.promises.stat(f.full);
        const dirRel = path.posix.dirname(f.rel);
        const folderId = ensureFolderPath(`${PCB_ROOT}/${f.lib.label}${dirRel === "." ? "" : `/${dirRel}`}`);
        const sent = await sendToTelegram({
          filePath: f.full,
          size: st.size,
          name: f.name,
          folderId,
          onProgress: (p) => (pcb.currentProgress = p),
        });
        const record = { id: newId(), name: f.name, size: st.size, mime: mimeOf(f.name), folderId, ...sent, createdAt: Date.now(), pcBackup: true };
        db.files.push(record);
        // versão antiga vai para a lixeira (dá para restaurar por 30 dias)
        if (f.prev && f.prev.fileId && db.files.some((x) => x.id === f.prev.fileId && !x.trashedAt)) {
          trashItems({ fileIds: [f.prev.fileId] });
          result.updated++;
        } else {
          result.uploaded++;
        }
        saveDb();
        pcbState.files[f.full] = { size: st.size, mtimeMs: Math.floor(st.mtimeMs), fileId: record.id };
        savePcbState();
      } catch (err) {
        if (err.code === "ENOENT") continue; // apagado durante o backup
        result.failed++;
        pcb.lastError = `${f.name}: ${err.message}`;
        console.error("Backup do PC falhou em", f.full, "-", err.message);
        if (/FLOOD|AUTH_KEY|SESSION/i.test(err.message)) break;
      }
      pcb.done++;
      pcb.bytesDone += f.size;
    }
  } catch (err) {
    pcb.lastError = err.message;
  } finally {
    pcb.running = false;
    pcb.phase = "";
    pcb.current = "";
    pcb.lastResult = { ...result, finishedAt: Date.now() };
    config.pcBackup = { ...pcbConfig(), lastRunAt: pcb.lastRunAt };
    saveConfig();
    if (result.uploaded || result.updated) {
      console.log(`💻 Backup do PC: ${result.uploaded} novo(s), ${result.updated} atualizado(s)${result.failed ? `, ${result.failed} com erro` : ""}`);
    }
  }
}

// confere a cada minuto se já está na hora
setInterval(() => {
  const cfg = pcbConfig();
  if (!cfg.enabled || pcb.running) return;
  const last = cfg.lastRunAt || 0;
  if (Date.now() - last >= cfg.intervalMin * 60 * 1000) runPcBackup("agendado");
}, 60 * 1000);

app.get("/api/pcbackup", requireAuth, (req, res) => {
  const cfg = pcbConfig();
  const paths = resolveLibPaths();
  res.json({
    enabled: cfg.enabled,
    intervalMin: cfg.intervalMin,
    intervals: PCB_INTERVALS,
    lastRunAt: cfg.lastRunAt || null,
    root: PCB_ROOT,
    rootFolderId: db.folders.find((f) => f.name === PCB_ROOT && !f.parentId && !f.trashedAt)?.id || null,
    libraries: PCB_LIBS.map((l) => ({
      key: l.key,
      label: l.label,
      icon: l.icon,
      path: paths[l.key],
      exists: !!paths[l.key] && fs.existsSync(paths[l.key]),
      selected: cfg.libraries.includes(l.key),
    })),
    status: { ...pcb, stopRequested: undefined },
  });
});

// quanto falta enviar de cada pasta (pode demorar um pouco em pastas grandes)
app.get(
  "/api/pcbackup/estimate",
  requireAuth,
  wrap(async (req, res) => {
    const out = {};
    for (const l of PCB_LIBS) {
      const { list, tooBig, total } = await pcbPending([l.key]);
      out[l.key] = { count: list.length, size: list.reduce((s, f) => s + f.size, 0), tooBig, total };
    }
    res.json(out);
  })
);

app.post("/api/pcbackup", requireAuth, (req, res) => {
  const cfg = pcbConfig();
  if (Array.isArray(req.body.libraries)) cfg.libraries = req.body.libraries.filter((k) => PCB_LIBS.some((l) => l.key === k));
  if (typeof req.body.enabled === "boolean") cfg.enabled = req.body.enabled;
  if (PCB_INTERVALS.includes(Number(req.body.intervalMin))) cfg.intervalMin = Number(req.body.intervalMin);
  config.pcBackup = cfg;
  saveConfig();
  if (cfg.enabled && req.body.enabled === true) runPcBackup("ativado");
  res.json({ ok: true });
});

app.post("/api/pcbackup/run", requireAuth, (req, res) => {
  if (!pcbConfig().libraries.length) return res.status(400).json({ error: "Marque pelo menos uma pasta" });
  runPcBackup("manual");
  res.json({ ok: true });
});

app.post("/api/pcbackup/stop", requireAuth, (req, res) => {
  pcb.stopRequested = true;
  res.json({ ok: true });
});

// ----- Download / streaming (com suporte a Range p/ vídeos) -----
app.get(
  "/api/files/:id/stream",
  requireAuth,
  wrap(async (req, res) => {
    const file = db.files.find((f) => f.id === req.params.id);
    if (!file) return res.status(404).json({ error: "Arquivo não encontrado" });
    await sendFileContent(req, res, file, { download: !!req.query.download });
  })
);

// envia o conteúdo de um arquivo (usado pela página e pela unidade do Explorador)
async function sendFileContent(req, res, file, { download = false } = {}) {
  {
    // arquivo dividido em partes: cada parte é uma mensagem
    const pieces = file.parts || (file.messageId ? [{ messageId: file.messageId, size: file.size }] : []);
    const msgs = pieces.length ? await client.getMessages("me", { ids: pieces.map((p) => p.messageId) }) : [];
    if (msgs.length !== pieces.length || msgs.some((m) => !m || !m.media)) {
      return res.status(410).json({ error: "A mensagem foi apagada no Telegram" });
    }
    const size = pieces.length ? file.size : 0;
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

    const disposition = download ? "attachment" : "inline";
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

    try {
      let pieceStart = 0;
      for (let i = 0; i < pieces.length && !aborted; i++) {
        const pieceSize = pieces[i].size;
        const pieceEnd = pieceStart + pieceSize - 1;
        if (pieceEnd >= start && pieceStart <= end) {
          // trecho pedido dentro desta parte
          const from = Math.max(start, pieceStart) - pieceStart;
          const to = Math.min(end, pieceEnd) - pieceStart;
          // O Telegram exige offsets alinhados; começamos no bloco certo e descartamos o excesso
          const aligned = from - (from % CHUNK);
          let skip = from - aligned;
          let remaining = to - from + 1;
          for await (const chunk of client.iterDownload({
            file: msgs[i].media,
            offset: bigInt(aligned),
            requestSize: CHUNK,
            fileSize: bigInt(pieceSize),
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
        }
        pieceStart += pieceSize;
      }
    } catch (err) {
      console.error("Erro no download:", err.message);
    }
    res.end();
  }
}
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

// Dentro do aplicativo: o app espera "ready" para abrir a janela e chama "shutdown" ao sair
if (IS_APP) {
  module.exports.ready = (async () => {
    await restoreSession();
    purgeExpired();
    await new Promise((resolve, reject) => app.listen(PORT, HOST, resolve).once("error", reject));
    console.log(`☁️  InfiniteDrive rodando em ${URL_LOCAL} (aplicativo)`);
    return URL_LOCAL;
  })();
  module.exports.shutdown = shutdown;
  module.exports.isBusy = () => pcb.running || jobs.size > 0; // backup ou envio em andamento
  module.exports.dataDir = DATA_DIR;
  // para a unidade "Infinite" no Explorador (electron/drive.js)
  module.exports.isLoggedIn = () => !!(client && me);
  module.exports.davInfo = () => ({ url: `${URL_LOCAL}/dav`, ...davCredentials() });
} else (async function start() {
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
  purgeExpired(); // apaga de vez o que está na lixeira há mais de 30 dias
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
