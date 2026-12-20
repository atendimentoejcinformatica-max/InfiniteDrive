// =============================================================
//  InfiniteDrive - WebDAV
//  Mostra as pastas do InfiniteDrive como um "disco de rede" em /dav.
//  É por aqui que a unidade "Infinite" do Explorador de Arquivos (rclone + WinFsp)
//  lê e grava os arquivos. Tudo continua indo para o Telegram.
//
//  Métodos: OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL, MOVE, COPY
//  Acesso só com usuário e senha (Basic), gerados sozinhos e guardados no config.json.
// =============================================================
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");

// tamanho que a unidade mostra no Windows: 1 PB
const TOTAL_BYTES = 1024 ** 5;

module.exports = function createDav(ctx) {
  // ctx: { getDb, getClient, isLoggedIn, getCredentials, live, newId, saveDb, trashItems, queueCaptions,
  //        sendToTelegram, sendFileContent, descendantFolderIds, cleanFolderName, mimeOf, msgIdsOf, TMP_DIR }
  const router = express.Router();
  const BASE = "/dav";

  // ---------- acesso ----------
  router.use((req, res, next) => {
    // navegador de outro site nunca entra aqui
    if (req.headers.origin) return res.status(403).end();
    const { user, pass } = ctx.getCredentials();
    const m = /^Basic (.+)$/i.exec(req.headers.authorization || "");
    const given = m ? Buffer.from(m[1], "base64").toString("utf8") : "";
    const expected = `${user}:${pass}`;
    const ok =
      given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
    if (!ok) {
      res.setHeader("WWW-Authenticate", 'Basic realm="InfiniteDrive"');
      return res.status(401).end();
    }
    if (!ctx.isLoggedIn()) return res.status(503).send("Faça login no InfiniteDrive primeiro");
    next();
  });

  // ---------- caminhos ----------
  // Dentro de uma pasta, dois itens podem ter o mesmo nome. No disco cada nome precisa ser único,
  // então os repetidos ganham um sufixo com o começo do id: "foto (a1b2c3).jpg".
  function childrenOf(folderId) {
    const db = ctx.getDb();
    const byTime = (a, b) => (a.createdAt || 0) - (b.createdAt || 0);
    const folders = db.folders.filter((f) => ctx.live(f) && (f.parentId || null) === folderId).sort(byTime);
    const files = db.files.filter((f) => ctx.live(f) && (f.folderId || null) === folderId).sort(byTime);
    const used = new Set();
    const out = [];
    const add = (item, isDir) => {
      let name = item.name;
      if (used.has(name.toLowerCase())) {
        const ext = isDir ? "" : path.extname(name);
        name = `${name.slice(0, name.length - ext.length)} (${item.id.slice(0, 6)})${ext}`;
      }
      used.add(name.toLowerCase());
      out.push({ name, isDir, item });
    };
    folders.forEach((f) => add(f, true));
    files.forEach((f) => add(f, false));
    return out;
  }

  function splitPath(urlPath) {
    return urlPath
      .split("/")
      .filter(Boolean)
      .map((s) => {
        try {
          return decodeURIComponent(s);
        } catch {
          return s;
        }
      });
  }

  // devolve { isDir, item (null = raiz), parentId, name } ou null se não existe
  function resolve(segments) {
    let folderId = null;
    if (!segments.length) return { isDir: true, item: null, parentId: null, name: "" };
    for (let i = 0; i < segments.length; i++) {
      const want = segments[i].toLowerCase(); // o Windows não diferencia maiúsculas
      const hit = childrenOf(folderId).find((c) => c.name.toLowerCase() === want);
      if (!hit) return null;
      if (i === segments.length - 1) return { isDir: hit.isDir, item: hit.item, parentId: folderId, name: hit.name };
      if (!hit.isDir) return null;
      folderId = hit.item.id;
    }
    return null;
  }

  // pasta onde o último pedaço do caminho vai ficar: { folderId, name } ou null
  function resolveParent(segments) {
    if (!segments.length) return null;
    const parent = resolve(segments.slice(0, -1));
    if (!parent || !parent.isDir) return null;
    return { folderId: parent.item ? parent.item.id : null, name: segments[segments.length - 1] };
  }

  const reqSegments = (req) => splitPath(req.path);

  // ---------- PROPFIND ----------
  const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const hrefOf = (segments, isDir) =>
    BASE + "/" + segments.map((s) => encodeURIComponent(s)).join("/") + (isDir && segments.length ? "/" : "");

  function usedBytes() {
    return ctx.getDb().files.filter(ctx.live).reduce((s, f) => s + (f.size || 0), 0);
  }

  function propXml(segments, entry) {
    const { isDir, item } = entry;
    const when = new Date((item && (item.modifiedAt || item.createdAt)) || Date.now());
    const props = [
      `<D:displayname>${esc(segments.length ? segments[segments.length - 1] : "Infinite")}</D:displayname>`,
      `<D:getlastmodified>${when.toUTCString()}</D:getlastmodified>`,
      `<D:creationdate>${new Date((item && item.createdAt) || Date.now()).toISOString()}</D:creationdate>`,
    ];
    if (isDir) {
      props.push("<D:resourcetype><D:collection/></D:resourcetype>");
      if (!segments.length) {
        const used = usedBytes();
        props.push(`<D:quota-used-bytes>${used}</D:quota-used-bytes>`);
        props.push(`<D:quota-available-bytes>${Math.max(0, TOTAL_BYTES - used)}</D:quota-available-bytes>`);
      }
    } else {
      props.push("<D:resourcetype/>");
      props.push(`<D:getcontentlength>${item.size || 0}</D:getcontentlength>`);
      props.push(`<D:getcontenttype>${esc(item.mime || "application/octet-stream")}</D:getcontenttype>`);
      props.push(`<D:getetag>"${item.id}-${item.size || 0}"</D:getetag>`);
    }
    return (
      `<D:response><D:href>${esc(hrefOf(segments, isDir))}</D:href>` +
      `<D:propstat><D:prop>${props.join("")}</D:prop><D:status>HTTP/1.1 200 OK</D:status></D:propstat></D:response>`
    );
  }

  router.use((req, res, next) => {
    if (req.method !== "PROPFIND") return next();
    req.resume(); // o corpo (quais propriedades) é ignorado: devolvemos sempre as mesmas
    const segments = reqSegments(req);
    const entry = resolve(segments);
    if (!entry) return res.status(404).end();
    const parts = [propXml(entry.isDir ? segments : segments, entry)];
    const depth = String(req.headers.depth ?? "1");
    if (entry.isDir && depth !== "0") {
      for (const c of childrenOf(entry.item ? entry.item.id : null)) {
        parts.push(propXml([...segments, c.name], c));
      }
    }
    res.status(207);
    res.setHeader("Content-Type", 'application/xml; charset="utf-8"');
    res.send(`<?xml version="1.0" encoding="utf-8"?><D:multistatus xmlns:D="DAV:">${parts.join("")}</D:multistatus>`);
  });

  // ---------- OPTIONS ----------
  router.options("*", (req, res) => {
    res.setHeader("DAV", "1");
    res.setHeader("Allow", "OPTIONS, PROPFIND, GET, HEAD, PUT, DELETE, MKCOL, MOVE, COPY");
    res.setHeader("MS-Author-Via", "DAV");
    res.status(200).end();
  });

  const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

  // ---------- GET / HEAD ----------
  router.get(
    "*",
    wrap(async (req, res) => {
      const entry = resolve(reqSegments(req));
      if (!entry) return res.status(404).end();
      if (entry.isDir) return res.status(405).end();
      const f = entry.item;
      if (req.method === "HEAD") {
        res.setHeader("Content-Type", f.mime || "application/octet-stream");
        res.setHeader("Content-Length", f.size || 0);
        res.setHeader("Accept-Ranges", "bytes");
        res.setHeader("Last-Modified", new Date(f.modifiedAt || f.createdAt || Date.now()).toUTCString());
        return res.status(200).end();
      }
      await ctx.sendFileContent(req, res, f, { download: true });
    })
  );

  // ---------- PUT: grava um arquivo (vai para o Telegram) ----------
  router.put(
    "*",
    wrap(async (req, res) => {
      const segments = reqSegments(req);
      const target = resolveParent(segments);
      if (!target) return res.status(409).end(); // a pasta não existe
      const existing = resolve(segments);
      if (existing && existing.isDir) return res.status(405).end();

      const tmp = path.join(ctx.TMP_DIR, `dav-${ctx.newId()}`);
      try {
        await new Promise((ok, fail) => {
          const out = fs.createWriteStream(tmp);
          req.pipe(out);
          out.on("finish", ok);
          out.on("error", fail);
          req.on("error", fail);
          req.on("aborted", () => fail(new Error("Envio interrompido")));
        });
        const size = (await fs.promises.stat(tmp)).size;
        const name = ctx.cleanFolderName(target.name) || "arquivo";
        // arquivo vazio (ex.: "Novo documento de texto"): o Telegram não aceita, então só fica na lista
        const sent =
          size === 0 ? { empty: true } : await ctx.sendToTelegram({ filePath: tmp, size, name, folderId: target.folderId });
        const db = ctx.getDb();
        const now = Date.now();
        const record = { id: ctx.newId(), name, size, mime: ctx.mimeOf(name), folderId: target.folderId, ...sent, createdAt: now };
        if (existing) {
          // substituiu: a versão anterior vai para a lixeira (30 dias para restaurar)
          record.createdAt = existing.item.createdAt || now;
          record.modifiedAt = now;
          record.favorite = existing.item.favorite;
          ctx.trashItems({ fileIds: [existing.item.id] });
        }
        db.files.push(record);
        ctx.saveDb();
        res.status(existing ? 204 : 201).end();
      } finally {
        fs.promises.unlink(tmp).catch(() => {});
      }
    })
  );

  // ---------- DELETE: manda para a lixeira ----------
  router.delete("*", (req, res) => {
    const entry = resolve(reqSegments(req));
    if (!entry || !entry.item) return res.status(entry ? 403 : 404).end();
    ctx.trashItems(entry.isDir ? { folderIds: [entry.item.id] } : { fileIds: [entry.item.id] });
    res.status(204).end();
  });

  // ---------- MKCOL: nova pasta ----------
  router.use((req, res, next) => {
    if (req.method !== "MKCOL") return next();
    req.resume();
    const segments = reqSegments(req);
    if (resolve(segments)) return res.status(405).end(); // já existe
    const target = resolveParent(segments);
    if (!target) return res.status(409).end();
    const name = ctx.cleanFolderName(target.name);
    if (!name) return res.status(400).end();
    ctx.getDb().folders.push({ id: ctx.newId(), name, parentId: target.folderId, createdAt: Date.now() });
    ctx.saveDb();
    res.status(201).end();
  });

  // ---------- MOVE e COPY ----------
  function destinationSegments(req) {
    const raw = req.headers.destination;
    if (!raw) return null;
    let p;
    try {
      p = new URL(raw, `http://${req.headers.host}`).pathname;
    } catch {
      return null;
    }
    if (p !== BASE && !p.startsWith(BASE + "/")) return null;
    return splitPath(p.slice(BASE.length));
  }

  // remove o que está no destino (quando Overwrite permite); devolve false se não pode
  function clearDestination(req, dest) {
    if (!dest) return true;
    if (String(req.headers.overwrite || "T").toUpperCase() === "F") return false;
    if (dest.item) ctx.trashItems(dest.isDir ? { folderIds: [dest.item.id] } : { fileIds: [dest.item.id] });
    return true;
  }

  router.use(
    wrap(async (req, res, next) => {
      if (req.method !== "MOVE" && req.method !== "COPY") return next();
      req.resume();
      const segments = reqSegments(req);
      const src = resolve(segments);
      if (!src || !src.item) return res.status(src ? 403 : 404).end();
      const destSegs = destinationSegments(req);
      if (!destSegs || !destSegs.length) return res.status(400).end();
      const target = resolveParent(destSegs);
      if (!target) return res.status(409).end();
      const name = ctx.cleanFolderName(target.name);
      if (!name) return res.status(400).end();

      if (src.isDir && target.folderId && ctx.descendantFolderIds(src.item.id).includes(target.folderId)) {
        return res.status(403).end(); // pasta para dentro dela mesma
      }
      const dest = resolve(destSegs);
      const same = dest && dest.item && dest.item.id === src.item.id;
      if (!same && !clearDestination(req, dest)) return res.status(412).end();
      const status = dest && !same ? 204 : 201;

      if (req.method === "MOVE") {
        const f = src.item;
        if (src.isDir) {
          f.name = name;
          f.parentId = target.folderId;
          const ids = new Set(ctx.descendantFolderIds(f.id));
          ctx.queueCaptions(ctx.getDb().files.filter((x) => ids.has(x.folderId) && ctx.live(x)));
        } else {
          f.name = name;
          f.folderId = target.folderId;
          f.mime = ctx.mimeOf(name) !== "application/octet-stream" ? ctx.mimeOf(name) : f.mime;
          ctx.queueCaptions([f]);
        }
        ctx.saveDb();
        return res.status(status).end();
      }

      // COPY: o Telegram encaminha a mensagem para as Mensagens Salvas, sem enviar de novo
      if (src.isDir) await copyFolder(src.item, target.folderId, name);
      else await copyFile(src.item, target.folderId, name);
      ctx.saveDb();
      res.status(status).end();
    })
  );

  async function copyFile(file, folderId, name) {
    const ids = ctx.msgIdsOf(file);
    const copy = { ...file, id: ctx.newId(), name, folderId, createdAt: Date.now() };
    delete copy.hasThumb;
    delete copy.favorite;
    if (ids.length) {
      const client = ctx.getClient();
      const msgs = await client.forwardMessages("me", { messages: ids, fromPeer: "me" });
      const newIds = msgs.map((m) => m.id);
      if (newIds.length !== ids.length) throw new Error("Não deu para copiar no Telegram");
      copy.messageId = newIds[0];
      if (file.parts) copy.parts = file.parts.map((p, i) => ({ ...p, messageId: newIds[i] }));
    }
    ctx.getDb().files.push(copy);
    if (ids.length) ctx.queueCaptions([copy]);
    // a miniatura é a mesma do original
    const thumbs = ctx.thumbPath;
    if (file.hasThumb && thumbs) {
      try {
        await fs.promises.copyFile(thumbs(file.id), thumbs(copy.id));
        copy.hasThumb = true;
      } catch {}
    }
  }

  async function copyFolder(folder, parentId, name) {
    const db = ctx.getDb();
    const copy = { id: ctx.newId(), name, parentId, createdAt: Date.now() };
    db.folders.push(copy);
    for (const f of db.files.filter((x) => x.folderId === folder.id && ctx.live(x))) await copyFile(f, copy.id, f.name);
    for (const sub of db.folders.filter((x) => x.parentId === folder.id && ctx.live(x) && x.id !== copy.id)) {
      await copyFolder(sub, copy.id, sub.name);
    }
  }

  // ---------- o resto ----------
  router.use((req, res) => {
    req.resume();
    res.status(405).end();
  });

  // erros
  // eslint-disable-next-line no-unused-vars
  router.use((err, req, res, next) => {
    console.error("WebDAV:", err.message);
    if (!res.headersSent) res.status(500).send(err.message);
    else res.end();
  });

  return router;
};

module.exports.TOTAL_BYTES = TOTAL_BYTES;
