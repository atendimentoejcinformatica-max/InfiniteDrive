// =============================================================
//  Teste do WebDAV (webdav.js) sem Telegram: os arquivos ficam na memória.
//  Uso:  node test/dav-mock.js [porta]     (padrão 3199; usuário "infinite", senha "teste")
//  Serve para testar a unidade com o rclone sem mexer em conta nenhuma.
// =============================================================
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const createDav = require("../webdav");

const PORT = Number(process.argv[2]) || 3199;
const TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dav-mock-"));
const db = { folders: [], files: [] };
const blobs = new Map(); // messageId -> Buffer
let nextMsg = 1;
const newId = () => crypto.randomBytes(8).toString("hex");
const live = (x) => !x.trashedAt;
const msgIdsOf = (f) => (f.parts ? f.parts.map((p) => p.messageId) : f.messageId ? [f.messageId] : []);

function descendantFolderIds(id) {
  const ids = [id];
  for (let i = 0; i < ids.length; i++) db.folders.filter((f) => f.parentId === ids[i]).forEach((f) => ids.push(f.id));
  return ids;
}

const ctx = {
  getDb: () => db,
  getClient: () => ({
    forwardMessages: async (to, { messages }) =>
      messages.map((id) => {
        const m = nextMsg++;
        blobs.set(m, blobs.get(id));
        return { id: m };
      }),
  }),
  isLoggedIn: () => true,
  getCredentials: () => ({ user: "infinite", pass: "teste" }),
  live,
  newId,
  saveDb: () => {},
  trashItems: ({ fileIds = [], folderIds = [] }) => {
    const now = Date.now();
    for (const id of folderIds) {
      const ids = descendantFolderIds(id);
      db.folders.filter((f) => ids.includes(f.id)).forEach((f) => (f.trashedAt = now));
      db.files.filter((f) => ids.includes(f.folderId)).forEach((f) => (f.trashedAt = now));
    }
    db.files.filter((f) => fileIds.includes(f.id)).forEach((f) => (f.trashedAt = now));
  },
  queueCaptions: () => {},
  sendToTelegram: async ({ filePath }) => {
    const id = nextMsg++;
    blobs.set(id, fs.readFileSync(filePath));
    return { messageId: id };
  },
  sendFileContent: async (req, res, file) => {
    const buf = file.messageId ? blobs.get(file.messageId) : Buffer.alloc(0);
    res.setHeader("Accept-Ranges", "bytes");
    const r = /bytes=(\d*)-(\d*)/.exec(req.headers.range || "");
    if (r) {
      const start = r[1] === "" ? buf.length - Number(r[2]) : Number(r[1]);
      const end = r[1] !== "" && r[2] !== "" ? Math.min(Number(r[2]), buf.length - 1) : buf.length - 1;
      res.status(206).setHeader("Content-Range", `bytes ${start}-${end}/${buf.length}`);
      return res.end(buf.subarray(start, end + 1));
    }
    res.end(buf);
  },
  descendantFolderIds,
  cleanFolderName: (n) => String(n || "").replace(/[\/\\]/g, "-").trim(),
  mimeOf: () => "application/octet-stream",
  msgIdsOf,
  thumbPath: null,
  TMP_DIR,
};

const app = express();
app.use("/dav", createDav(ctx));
app.get("/debug/db", (req, res) => res.json(db));
app.listen(PORT, "127.0.0.1", () => console.log(`WebDAV de teste em http://127.0.0.1:${PORT}/dav`));
