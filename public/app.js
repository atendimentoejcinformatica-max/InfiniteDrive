// =============================================================
//  InfiniteDrive - interface web
// =============================================================
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const MB = 1024 * 1024;

const state = {
  view: "folder", // folder | recent | favorites | image | video | audio | doc
  folderId: null,
  query: "",
  sort: localStorage.getItem("id-sort") || "date-desc",
  layout: localStorage.getItem("id-layout") || "grid",
  data: null,
  shownFiles: [],
  shownFolders: [],
  selected: new Set(), // "file:ID" ou "folder:ID"
  lastClicked: null,
  queue: [],
  uploading: false,
  uploadStats: { done: 0, total: 0, failed: 0 },
  preview: -1,
  thumbTried: new Set(),
};

const VIEWS = {
  folder: { title: "Minha nuvem", icon: "☁️" },
  recent: { title: "Recentes", icon: "🕒", empty: "Os arquivos que você enviar aparecem aqui." },
  favorites: { title: "Favoritos", icon: "⭐", empty: "Clique com o botão direito em um item e escolha Favoritar." },
  image: { title: "Fotos", icon: "🖼️", empty: "Nenhuma foto ainda." },
  video: { title: "Vídeos", icon: "🎬", empty: "Nenhum vídeo ainda." },
  audio: { title: "Músicas", icon: "🎵", empty: "Nenhuma música ou áudio ainda." },
  doc: { title: "Documentos", icon: "📄", empty: "Nenhum documento ainda." },
  trash: { title: "Lixeira", icon: "🗑️", empty: "Nada na lixeira. O que você excluir fica aqui por 30 dias, e dá para restaurar." },
};
const KIND_COLOR = { image: "var(--c-image)", video: "var(--c-video)", audio: "var(--c-audio)", doc: "var(--c-doc)" };
const KIND_LABEL = { image: "Fotos", video: "Vídeos", audio: "Músicas", doc: "Documentos" };

// =============================================================
//  Utilitários
// =============================================================
async function api(url, options = {}) {
  const opts = { ...options, headers: { ...(options.headers || {}) } };
  if (opts.body && typeof opts.body !== "string") {
    opts.body = JSON.stringify(opts.body);
    opts.headers["Content-Type"] = "application/json";
  }
  let res;
  try {
    res = await fetch(url, opts);
  } catch {
    // o servidor do InfiniteDrive não respondeu (fechou ou está reiniciando)
    throw new Error("Sem conexão com o InfiniteDrive. Aguarde alguns segundos e tente de novo; se continuar, feche e abra o InfiniteDrive.");
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Erro ${res.status}`);
  return data;
}

function formatSize(bytes) {
  if (!bytes) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const i = Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024)));
  return `${(bytes / 1024 ** i).toFixed(i ? 1 : 0).replace(".", ",")} ${units[i]}`;
}

function formatDate(ts) {
  const d = Date.now() - ts;
  if (d < 60e3) return "agora mesmo";
  if (d < 3600e3) return `há ${Math.floor(d / 60e3)} min`;
  if (d < 86400e3) return `há ${Math.floor(d / 3600e3)} h`;
  if (d < 2 * 86400e3) return "ontem";
  return new Date(ts).toLocaleDateString("pt-BR", { day: "2-digit", month: "short", year: "numeric" });
}

function formatTime(sec) {
  if (!isFinite(sec) || sec < 0) return "";
  if (sec < 60) return `${Math.ceil(sec)}s`;
  if (sec < 3600) return `${Math.floor(sec / 60)}min ${Math.round(sec % 60)}s`;
  return `${Math.floor(sec / 3600)}h ${Math.floor((sec % 3600) / 60)}min`;
}

const extOf = (name) => (name.includes(".") ? name.split(".").pop().toLowerCase() : "");

function kindOfFile(file) {
  if (file.kind) return file.kind;
  const m = file.type || file.mime || "";
  if (m.startsWith("image/")) return "image";
  if (m.startsWith("video/")) return "video";
  if (m.startsWith("audio/")) return "audio";
  return "doc";
}

function iconFor(file) {
  const kind = kindOfFile(file);
  const ext = extOf(file.name);
  if (kind === "image") return "🖼️";
  if (kind === "video") return "🎬";
  if (kind === "audio") return "🎵";
  if (ext === "pdf") return "📕";
  if (["zip", "rar", "7z", "tar", "gz"].includes(ext)) return "🗜️";
  if (["doc", "docx", "odt", "txt", "md", "rtf"].includes(ext)) return "📝";
  if (["xls", "xlsx", "csv", "ods"].includes(ext)) return "📊";
  if (["ppt", "pptx", "odp"].includes(ext)) return "📽️";
  if (["exe", "msi", "apk", "iso"].includes(ext)) return "💿";
  if (["js", "ts", "py", "html", "css", "json", "java", "c", "cpp", "php"].includes(ext)) return "💻";
  return "📄";
}

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === "dataset") Object.assign(node.dataset, v);
    else if (k === "style") node.style.cssText = v;
    else node[k] = v;
  }
  children.flat().forEach((c) => c != null && node.append(c));
  return node;
}

// action (opcional): { label, fn } mostra um botão no aviso, como "Desfazer"
function toast(msg, type = "", action = null) {
  const t = el("div", { className: `toast ${type}` }, el("span", { textContent: msg }));
  if (action) {
    t.append(el("button", { textContent: action.label, onclick: () => { t.remove(); action.fn(); } }));
  }
  $("#toasts").append(t);
  setTimeout(() => t.remove(), action ? 7000 : 3500);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// =============================================================
//  Diálogo (substitui prompt/confirm do navegador)
// =============================================================
function ask({ title, text = "", input = null, okText = "OK", danger = false, tree = null }) {
  return new Promise((resolve) => {
    const box = $("#dialog-box");
    const inp = $("#dialog-input");
    const treeBox = $("#dialog-tree");
    $("#dialog-title").textContent = title;
    $("#dialog-text").textContent = text;
    $("#dialog-text").classList.toggle("hidden", !text);
    $("#dialog-ok").textContent = okText;
    box.classList.toggle("danger", danger);
    inp.classList.toggle("hidden", input === null);
    treeBox.classList.toggle("hidden", !tree);

    let chosen = null;
    if (input !== null) {
      inp.value = input;
      setTimeout(() => {
        inp.focus();
        const dot = inp.value.lastIndexOf(".");
        inp.setSelectionRange(0, dot > 0 ? dot : inp.value.length);
      }, 30);
    }
    if (tree) {
      chosen = tree.current;
      renderTree(treeBox, tree, (id) => (chosen = id));
    }

    $("#dialog").classList.remove("hidden");
    const close = (value) => {
      $("#dialog").classList.add("hidden");
      box.onsubmit = null;
      $("#dialog-cancel").onclick = null;
      resolve(value);
    };
    box.onsubmit = (e) => {
      e.preventDefault();
      if (input !== null) close(inp.value.trim() || null);
      else if (tree) close(chosen);
      else close(true);
    };
    $("#dialog-cancel").onclick = () => close(null);
    if (input === null) setTimeout(() => $("#dialog-ok").focus(), 30);
  });
}

function renderTree(box, { folders, current, disabled }, onPick) {
  box.replaceChildren();
  const pick = (btn, id) => {
    box.querySelectorAll("button").forEach((b) => b.classList.remove("on"));
    btn.classList.add("on");
    onPick(id);
  };
  const add = (id, name, depth) => {
    const btn = el("button", {
      type: "button",
      style: `padding-left:${10 + depth * 18}px`,
      disabled: disabled.has(id),
      textContent: `${id === "root" ? "☁️" : "📁"} ${name}`,
    });
    if ((current || "root") === id) btn.classList.add("on");
    btn.onclick = () => pick(btn, id);
    box.append(btn);
    folders
      .filter((f) => (f.parentId || "root") === id)
      .sort((a, b) => a.name.localeCompare(b.name))
      .forEach((f) => add(f.id, f.name, depth + 1));
  };
  add("root", "Minha nuvem", 0);
}

// =============================================================
//  Login
// =============================================================
function showStep(id) {
  const order = ["#step-phone", "#step-code", "#step-password"];
  $$(".step").forEach((s) => s.classList.add("hidden"));
  $(id).classList.remove("hidden");
  $$(".steps-indicator i").forEach((i, n) => i.classList.toggle("on", n <= order.indexOf(id)));
  $("#login-error").textContent = "";
  const first = $(id).querySelector("input");
  if (first) first.focus();
}

function bindLoginForm(id, url, onSuccess) {
  $(id).addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector("button[type=submit]");
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "Aguarde...";
    $("#login-error").textContent = "";
    try {
      const data = await api(url, { method: "POST", body: Object.fromEntries(new FormData(e.target)) });
      onSuccess(data);
    } catch (err) {
      $("#login-error").textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  });
}

function showCodeInfo(data) {
  $("#code-where").textContent = data.where || "Digite o código que o Telegram enviou para você.";
  $("#resend-code").classList.toggle("hidden", data.canResend === false);
}

bindLoginForm("#step-phone", "/api/login/start", (data) => {
  showStep("#step-code");
  showCodeInfo(data);
});

$("#resend-code").addEventListener("click", async () => {
  const btn = $("#resend-code");
  btn.disabled = true;
  $("#login-error").textContent = "";
  try {
    const data = await api("/api/login/resend", { method: "POST" });
    showCodeInfo(data);
    toast("Código reenviado 📨");
  } catch (err) {
    $("#login-error").textContent = err.message;
  } finally {
    btn.disabled = false;
  }
});
bindLoginForm("#step-code", "/api/login/code", (data) => {
  if (data.needPassword) showStep("#step-password");
  else {
    enterDrive(data.user, true);
    showRecovered(data.recovered);
  }
});
bindLoginForm("#step-password", "/api/login/password", (data) => {
  enterDrive(data.user, true);
  showRecovered(data.recovered);
});
$$("[data-back]").forEach((b) => b.addEventListener("click", () => showStep("#step-phone")));

$("#logout").addEventListener("click", async () => {
  const ok = await ask({
    title: "Sair da conta?",
    text: "Seus arquivos continuam guardados no Telegram. Para voltar, faça login de novo.",
    okText: "Sair",
    danger: true,
  });
  if (!ok) return;
  await api("/api/logout", { method: "POST" });
  location.reload();
});

// =============================================================
//  Drive: carregar e desenhar
// =============================================================
function enterDrive(user, welcome = false) {
  $("#login").classList.add("hidden");
  $("#drive").classList.remove("hidden");
  $("#user-name").textContent = user.name || "Você";
  $("#user-handle").textContent = user.username ? `@${user.username}` : user.premium ? "Telegram Premium ⭐" : "Conta do Telegram";
  $("#avatar").textContent = (user.name || "?").trim().charAt(0).toUpperCase();
  if (welcome) toast(`Bem-vindo, ${user.name || ""}! 👋`);
  applyLayoutButtons();
  $("#sort").value = state.sort;
  load();
}

async function load() {
  const pcbMode = state.view === "pcbackup" && !state.query;
  $("#pcb-panel").classList.toggle("hidden", !pcbMode);
  if (pcbMode) {
    $$("#nav button").forEach((b) => b.classList.toggle("active", b.dataset.view === "pcbackup"));
    ["#folders-section", "#files-section", "#empty", "#trash-bar", "#selection-bar"].forEach((s) => $(s).classList.add("hidden"));
    $("#breadcrumbs").replaceChildren(el("span", { textContent: "💻 Backup do PC" }));
    $("#page-sub").textContent = "Envia sozinho as pastas do seu computador para a nuvem";
    return loadPcb(true);
  }
  const params = new URLSearchParams({ view: state.view === "pcbackup" ? "folder" : state.view, folder: state.folderId || "root" });
  if (state.query) params.set("q", state.query);
  try {
    state.data = await api(`/api/list?${params}`);
    // remove da seleção o que não existe mais
    const keys = new Set([
      ...state.data.files.map((f) => `file:${f.id}`),
      ...state.data.folders.map((f) => `folder:${f.id}`),
    ]);
    state.selected.forEach((k) => !keys.has(k) && state.selected.delete(k));
    render();
  } catch (err) {
    if (/login/i.test(err.message)) location.reload();
    toast(err.message, "error");
  }
}

function setView(view) {
  state.view = view;
  state.folderId = null;
  state.query = "";
  $("#search").value = "";
  state.selected.clear();
  closeSidebar();
  load();
}

function openFolder(id) {
  state.view = "folder";
  state.folderId = id;
  state.query = "";
  $("#search").value = "";
  state.selected.clear();
  load();
}

function sortItems(files, folders) {
  const [field, dir] = state.sort.split("-");
  const mul = dir === "asc" ? 1 : -1;
  const cmp = {
    date: (a, b) => (a.createdAt - b.createdAt) * mul,
    name: (a, b) => a.name.localeCompare(b.name, "pt-BR", { numeric: true }) * mul,
    size: (a, b) => ((a.size || 0) - (b.size || 0)) * mul,
  }[field];
  const folderCmp = field === "size" ? (a, b) => a.name.localeCompare(b.name) : cmp;
  return [files.slice().sort(cmp), folders.slice().sort(folderCmp)];
}

function render() {
  const data = state.data;
  [state.shownFiles, state.shownFolders] = sortItems(data.files, data.folders);

  // menu lateral
  $$("#nav button").forEach((b) => b.classList.toggle("active", !state.query && b.dataset.view === state.view));
  for (const k of Object.keys(KIND_LABEL)) {
    $(`[data-count="${k}"]`).textContent = data.stats.countByKind[k] || "";
  }
  $('[data-count="trash"]').textContent = data.stats.trash?.count || "";
  $("#trash-bar").classList.toggle("hidden", state.view !== "trash");
  if (data.trashDays) $("#trash-days").textContent = data.trashDays;
  renderStorage(data.stats);

  // título
  const crumbs = $("#breadcrumbs");
  crumbs.replaceChildren();
  if (state.query) {
    crumbs.append(el("span", { textContent: `🔍 Resultados para "${state.query}"` }));
  } else if (state.view === "folder") {
    const trail = [{ id: null, name: "☁️ Minha nuvem" }, ...data.path];
    trail.forEach((c, i) => {
      if (i) crumbs.append(el("span", { className: "sep", textContent: "›" }));
      const b = el("button", { textContent: c.name, onclick: () => openFolder(c.id) });
      makeDropTarget(b, c.id);
      crumbs.append(b);
    });
  } else {
    const v = VIEWS[state.view];
    crumbs.append(el("span", { textContent: `${v.icon} ${v.title}` }));
  }

  const nFiles = state.shownFiles.length;
  const nFolders = state.shownFolders.length;
  const size = state.shownFiles.reduce((s, f) => s + f.size, 0);
  const parts = [];
  if (nFolders) parts.push(`${nFolders} pasta${nFolders > 1 ? "s" : ""}`);
  parts.push(`${nFiles} arquivo${nFiles === 1 ? "" : "s"}`);
  if (size) parts.push(formatSize(size));
  $("#page-sub").textContent = parts.join(" · ");

  // pastas
  const folderBox = $("#folders");
  folderBox.replaceChildren(...state.shownFolders.map(folderCard));
  $("#folders-section").classList.toggle("hidden", !nFolders);

  // arquivos
  const filesBox = $("#files");
  filesBox.replaceChildren();
  if (state.layout === "grid") {
    filesBox.className = "file-grid";
    filesBox.append(...state.shownFiles.map(fileCard));
  } else {
    filesBox.className = "file-list";
    const showLoc = state.view !== "folder" || state.query;
    filesBox.append(
      el(
        "div",
        { className: "list-head" },
        el("span"),
        el("span", { textContent: "Nome" }),
        el("span", { className: "c-loc", textContent: showLoc ? "Local" : "" }),
        el("span", { textContent: "Tamanho" }),
        el("span", { className: "c-date", textContent: "Enviado" }),
        el("span")
      ),
      ...state.shownFiles.map((f) => fileRow(f, showLoc))
    );
  }
  $("#files-section").classList.toggle("hidden", !nFiles);

  // vazio
  const isEmpty = !nFiles && !nFolders;
  $("#empty").classList.toggle("hidden", !isEmpty);
  if (isEmpty) {
    if (state.query) {
      $("#empty-title").textContent = "Nada encontrado";
      $("#empty-text").textContent = "Tente buscar por outro nome.";
    } else if (state.view === "folder") {
      $("#empty-title").textContent = state.folderId ? "Esta pasta está vazia" : "Sua nuvem está vazia";
      $("#empty-text").innerHTML = "Arraste arquivos para esta janela ou clique em <b>＋ Novo</b>.";
    } else {
      $("#empty-title").textContent = `Nada em ${VIEWS[state.view].title}`;
      $("#empty-text").textContent = VIEWS[state.view].empty;
    }
  }

  updateSelectionUI();
}

function renderStorage(stats) {
  $("#storage-used").textContent = formatSize(stats.totalSize);
  const bar = $("#storage-bar");
  const legend = $("#storage-legend");
  bar.replaceChildren();
  legend.replaceChildren();
  for (const k of Object.keys(KIND_LABEL)) {
    const pct = stats.totalSize ? (stats.byKind[k] / stats.totalSize) * 100 : 0;
    if (pct > 0) bar.append(el("div", { style: `width:${pct}%;background:${KIND_COLOR[k]}`, title: `${KIND_LABEL[k]}: ${formatSize(stats.byKind[k])}` }));
    legend.append(el("span", {}, el("i", { style: `background:${KIND_COLOR[k]}` }), `${KIND_LABEL[k]} ${formatSize(stats.byKind[k])}`));
  }

  // backup automático no Telegram
  const line = $("#backup-line");
  const b = stats.backup || {};
  line.classList.toggle("ok", !b.pending && !!b.lastAt);
  line.replaceChildren();
  if (b.pending) {
    line.append("🛡️ Salvando backup no Telegram...");
    clearTimeout(backupRefresh);
    backupRefresh = setTimeout(refreshStorage, 8000);
  } else if (b.lastAt) {
    line.append("🛡️ ", el("b", { textContent: "Backup em dia" }), ` · ${formatDate(b.lastAt)}`);
  } else {
    line.append("🛡️ Backup automático ativado");
  }
}

let backupRefresh;
async function refreshStorage() {
  try {
    const data = await api("/api/list?view=recent");
    renderStorage(data.stats);
  } catch {}
}

$("#recover-btn").addEventListener("click", async () => {
  const ok = await ask({
    title: "Recuperar arquivos do Telegram?",
    text: "O InfiniteDrive vai procurar nas suas Mensagens Salvas os arquivos enviados por ele que não aparecem aqui e recolocar cada um na pasta certa.\nNada é apagado.",
    okText: "Recuperar",
  });
  if (!ok) return;
  const btn = $("#recover-btn");
  btn.disabled = true;
  btn.textContent = "🔄 Procurando no Telegram...";
  try {
    const r = await api("/api/recover", { method: "POST" });
    showRecovered(r, true);
    load();
  } catch (err) {
    toast(err.message, "error");
  } finally {
    btn.disabled = false;
    btn.textContent = "🔄 Recuperar arquivos do Telegram";
  }
});

function showRecovered(r, manual = false) {
  if (!r) return;
  if (r.restored) toast(`🛡️ Backup restaurado: ${r.files} arquivo(s) e ${r.folders} pasta(s) de volta!`);
  else if (r.added) toast(`🔄 ${r.added} arquivo(s) recuperado(s) do Telegram`);
  else if (manual) toast("Tudo certo: nenhum arquivo faltando 👍");
}

// ---------- cartões ----------
function expireText(at) {
  const days = Math.max(0, Math.ceil((at - Date.now()) / 86400000));
  return days <= 1 ? "apaga em menos de 1 dia" : `apaga em ${days} dias`;
}

function folderCard(f) {
  const key = `folder:${f.id}`;
  const card = el(
    "div",
    { className: "folder", draggable: true, dataset: { key } },
    el("span", { className: "check", title: "Selecionar" }),
    el("span", { className: "f-ico", textContent: f.favorite ? "⭐" : "📁" }),
    el(
      "div",
      { className: "f-text" },
      el("div", { className: "f-name", textContent: f.name, title: f.name }),
      el("div", { className: "f-sub", textContent: `${f.items} ite${f.items === 1 ? "m" : "ns"}${f.expiresAt ? ` · ${expireText(f.expiresAt)}` : ""}` })
    ),
    el("button", { className: "icon-btn more", title: "Mais opções", textContent: "⋯" })
  );
  if (f.trashedAt) {
    card.draggable = false;
    bindItem(card, key, () => restoreItems([key]));
    return card;
  }
  bindItem(card, key, () => openFolder(f.id));
  makeDropTarget(card, f.id);
  return card;
}

function fileCard(f) {
  const key = `file:${f.id}`;
  const thumb = el("div", { className: "thumb", dataset: { thumbFor: f.id } });
  fillThumb(thumb, f);
  const sub = f.expiresAt
    ? `${formatSize(f.size)} · ${expireText(f.expiresAt)}`
    : state.view !== "folder" || state.query ? `${formatSize(f.size)} · ${f.location}` : `${formatSize(f.size)} · ${formatDate(f.createdAt)}`;
  const card = el(
    "div",
    { className: "card", draggable: true, dataset: { key } },
    el("span", { className: "check", title: "Selecionar" }),
    thumb,
    f.favorite ? el("span", { className: "fav-badge", textContent: "⭐" }) : null,
    el(
      "div",
      { className: "card-body" },
      el("div", { className: "card-text" }, el("div", { className: "card-name", textContent: f.name, title: f.name }), el("div", { className: "card-meta", textContent: sub })),
      el("button", { className: "icon-btn more", title: "Mais opções", textContent: "⋯" })
    )
  );
  bindItem(card, key, () => openPreview(f));
  return card;
}

function fileRow(f, showLoc) {
  const key = `file:${f.id}`;
  const mini = el("div", { className: "mini", dataset: { thumbFor: f.id } });
  fillThumb(mini, f);
  const row = el(
    "div",
    { className: "row", draggable: true, dataset: { key } },
    el("span", { className: "check", title: "Selecionar" }),
    el("div", { className: "row-name" }, mini, el("span", { textContent: (f.favorite ? "⭐ " : "") + f.name, title: f.name })),
    el("div", { className: "meta c-loc", textContent: showLoc ? f.location : "" }),
    el("div", { className: "meta", textContent: formatSize(f.size) }),
    el("div", { className: `meta c-date${f.expiresAt ? " expire" : ""}`, textContent: f.expiresAt ? expireText(f.expiresAt) : formatDate(f.createdAt) }),
    el("button", { className: "icon-btn more", title: "Mais opções", textContent: "⋯" })
  );
  bindItem(row, key, () => openPreview(f));
  return row;
}

function fillThumb(box, f) {
  const isMini = box.classList.contains("mini");
  box.replaceChildren();
  if (f.hasThumb) {
    box.append(el("img", { src: `/api/files/${f.id}/thumb?v=${f.thumbV || 1}`, loading: "lazy", alt: "", draggable: false }));
  } else {
    box.append(el("span", { className: isMini ? "" : "big-ico", textContent: iconFor(f) }));
    queueThumb(f);
  }
  if (!isMini) {
    if (f.kind === "video") box.append(el("span", { className: "play", textContent: "▶" }));
    const ext = extOf(f.name);
    if (ext) box.append(el("span", { className: "ext", textContent: ext, style: `background:${KIND_COLOR[f.kind]}` }));
  }
}

// =============================================================
//  Seleção, cliques e menu do botão direito
// =============================================================
function itemByKey(key) {
  const [type, id] = key.split(":");
  const list = type === "file" ? state.data.files : state.data.folders;
  return { type, item: list.find((x) => x.id === id) };
}

function orderedKeys() {
  return [...state.shownFolders.map((f) => `folder:${f.id}`), ...state.shownFiles.map((f) => `file:${f.id}`)];
}

function bindItem(node, key, open) {
  node.addEventListener("click", (e) => {
    if (e.target.closest(".more")) {
      e.stopPropagation();
      const r = e.target.getBoundingClientRect();
      showContextMenu(key, r.left, r.bottom + 4);
      return;
    }
    if (e.target.closest(".check") || e.ctrlKey || e.metaKey) {
      toggleSelect(key);
    } else if (e.shiftKey && state.lastClicked) {
      const keys = orderedKeys();
      const [a, b] = [keys.indexOf(state.lastClicked), keys.indexOf(key)].sort((x, y) => x - y);
      keys.slice(a, b + 1).forEach((k) => state.selected.add(k));
      updateSelectionUI();
    } else if (state.selected.size) {
      toggleSelect(key);
    } else {
      open();
    }
    state.lastClicked = key;
  });
  node.addEventListener("dblclick", (e) => {
    if (!e.target.closest(".check, .more")) {
      state.selected.clear();
      updateSelectionUI();
      open();
    }
  });
  node.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    showContextMenu(key, e.clientX, e.clientY);
  });
  node.addEventListener("dragstart", (e) => {
    const keys = state.selected.has(key) ? [...state.selected] : [key];
    e.dataTransfer.setData("application/x-infinitedrive", JSON.stringify(keys));
    e.dataTransfer.effectAllowed = "move";
  });
}

function toggleSelect(key) {
  if (state.selected.has(key)) state.selected.delete(key);
  else state.selected.add(key);
  updateSelectionUI();
}

function updateSelectionUI() {
  $$("[data-key]").forEach((n) => n.classList.toggle("selected", state.selected.has(n.dataset.key)));
  const n = state.selected.size;
  $(".page").classList.toggle("selecting", n > 0);
  $("#selection-bar").classList.toggle("hidden", !n);
  const inTrash = state.view === "trash";
  $$("#selection-bar [data-normal]").forEach((b) => b.classList.toggle("hidden", inTrash));
  $$("#selection-bar [data-trash]").forEach((b) => b.classList.toggle("hidden", !inTrash));
  $("#sel-count").textContent = `${n} selecionado${n > 1 ? "s" : ""}`;
}

function showContextMenu(key, x, y) {
  const multi = state.selected.has(key) && state.selected.size > 1;
  const keys = multi ? [...state.selected] : [key];
  const { type, item } = itemByKey(key);
  if (!item) return;
  const menu = $("#ctx");
  menu.replaceChildren();
  const add = (label, fn, cls = "") => menu.append(el("button", { className: cls, textContent: label, onclick: () => { hideContextMenu(); fn(); } }));

  if (state.view === "trash") {
    if (multi) menu.append(el("div", { className: "muted", style: "padding:6px 12px;font-size:12px", textContent: `${keys.length} itens selecionados` }));
    else if (type === "file") add("👁️ Visualizar", () => openPreview(item));
    add("↩️ Restaurar", () => restoreItems(keys));
    menu.append(el("hr"));
    add("✖ Excluir para sempre", () => purgeItems(keys), "danger");
  } else if (multi) {
    menu.append(el("div", { className: "muted", style: "padding:6px 12px;font-size:12px", textContent: `${keys.length} itens selecionados` }));
    add("⬇️ Baixar", () => bulkDownload(keys));
    add("📂 Mover para...", () => moveItems(keys));
    add("⭐ Favoritar", () => setFavorite(keys, true));
    menu.append(el("hr"));
    add("🗑️ Excluir", () => deleteItems(keys), "danger");
  } else {
    if (type === "folder") add("📂 Abrir", () => openFolder(item.id));
    else add("👁️ Visualizar", () => openPreview(item));
    if (type === "file") add("⬇️ Baixar", () => download(item));
    add("✏️ Renomear", () => renameItem(key));
    add("📂 Mover para...", () => moveItems(keys));
    add(item.favorite ? "☆ Remover dos favoritos" : "⭐ Favoritar", () => setFavorite(keys, !item.favorite));
    if (type === "file" && (state.view !== "folder" || state.query)) add("📍 Mostrar na pasta", () => openFolder(item.folderId));
    menu.append(el("hr"));
    add("🗑️ Excluir", () => deleteItems(keys), "danger");
  }

  menu.classList.remove("hidden");
  const { innerWidth: W, innerHeight: H } = window;
  const r = menu.getBoundingClientRect();
  menu.style.left = `${Math.min(x, W - r.width - 8)}px`;
  menu.style.top = `${Math.min(y, H - r.height - 8)}px`;
}

function hideContextMenu() {
  $("#ctx").classList.add("hidden");
}
document.addEventListener("click", (e) => {
  if (!e.target.closest("#ctx")) hideContextMenu();
  if (!e.target.closest(".new-wrap")) $("#new-menu").classList.add("hidden");
});
window.addEventListener("resize", hideContextMenu);
$(".page").addEventListener("scroll", hideContextMenu);

// clicar no fundo limpa a seleção
$(".page").addEventListener("click", (e) => {
  if (!e.target.closest("[data-key], #selection-bar") && state.selected.size) {
    state.selected.clear();
    updateSelectionUI();
  }
});

// =============================================================
//  Ações
// =============================================================
function download(file) {
  const a = el("a", { href: `/api/files/${file.id}/stream?download=1`, download: file.name });
  document.body.append(a);
  a.click();
  a.remove();
}

async function bulkDownload(keys) {
  const files = keys.map(itemByKey).filter((x) => x.type === "file" && x.item).map((x) => x.item);
  if (!files.length) return toast("Selecione arquivos (pastas não são baixadas de uma vez)");
  toast(`Baixando ${files.length} arquivo(s)...`);
  for (const f of files) {
    download(f);
    await sleep(600);
  }
}

async function renameItem(key) {
  const { type, item } = itemByKey(key);
  const name = await ask({ title: `Renomear ${type === "file" ? "arquivo" : "pasta"}`, input: item.name, okText: "Renomear" });
  if (!name || name === item.name) return;
  try {
    await api(`/api/${type}s/${item.id}`, { method: "PATCH", body: { name } });
    toast("Renomeado ✏️");
    load();
  } catch (err) {
    toast(err.message, "error");
  }
}

async function moveItems(keys, targetId) {
  const items = keys.map(itemByKey).filter((x) => x.item);
  if (targetId === undefined) {
    const folders = await api("/api/folders");
    // não deixa mover uma pasta para dentro dela mesma
    const disabled = new Set();
    for (const { type, item } of items) {
      if (type !== "folder") continue;
      const stack = [item.id];
      while (stack.length) {
        const id = stack.pop();
        disabled.add(id);
        folders.filter((f) => f.parentId === id).forEach((f) => stack.push(f.id));
      }
    }
    targetId = await ask({
      title: `Mover ${items.length > 1 ? `${items.length} itens` : `"${items[0].item.name}"`}`,
      text: "Escolha a pasta de destino:",
      okText: "Mover aqui",
      tree: { folders, current: state.folderId || "root", disabled },
    });
    if (!targetId) return;
  }
  const target = targetId || "root";
  let moved = 0;
  for (const { type, item } of items) {
    if (type === "folder" && item.id === target) continue;
    try {
      const body = type === "file" ? { folderId: target } : { parentId: target };
      await api(`/api/${type}s/${item.id}`, { method: "PATCH", body });
      moved++;
    } catch (err) {
      toast(`${item.name}: ${err.message}`, "error");
    }
  }
  if (moved) toast(`${moved} item(ns) movido(s) 📂`);
  state.selected.clear();
  load();
}

async function setFavorite(keys, favorite) {
  for (const k of keys) {
    const { type, item } = itemByKey(k);
    if (item) await api(`/api/${type}s/${item.id}`, { method: "PATCH", body: { favorite } }).catch(() => {});
  }
  toast(favorite ? "Adicionado aos favoritos ⭐" : "Removido dos favoritos");
  load();
}

// ---------- Backup do PC ----------
var pcbTimer = null;
var pcbEstimate = null;

async function loadPcb(fresh = false) {
  clearTimeout(pcbTimer);
  if (state.view !== "pcbackup" || state.query) return;
  let data;
  try {
    data = await api("/api/pcbackup");
  } catch (err) {
    return toast(err.message, "error");
  }
  if (fresh) {
    pcbEstimate = null;
    api("/api/pcbackup/estimate")
      .then((e) => {
        pcbEstimate = e;
        if (state.view === "pcbackup") renderPcb(data);
      })
      .catch(() => {});
  }
  renderPcb(data);
  pcbTimer = setTimeout(loadPcb, data.status.running ? 1500 : 10000);
}

function renderPcb(data) {
  const box = $("#pcb-panel");
  const st = data.status;
  const sel = new Set(data.libraries.filter((l) => l.selected).map((l) => l.key));
  const save = async (body) => {
    try {
      await api("/api/pcbackup", { method: "POST", body });
      loadPcb();
    } catch (err) {
      toast(err.message, "error");
    }
  };

  // interruptor principal
  const toggle = el("label", { className: "switch" },
    el("input", { type: "checkbox", checked: data.enabled, onchange: (e) => {
      if (e.target.checked && !sel.size) {
        e.target.checked = false;
        return toast("Marque pelo menos uma pasta abaixo", "error");
      }
      save({ enabled: e.target.checked });
      toast(e.target.checked ? "💻 Backup automático ligado" : "Backup automático desligado");
    } }),
    el("span", { className: "slider" })
  );
  const head = el("div", { className: "pcb-head" },
    el("div", {},
      el("h3", { textContent: data.enabled ? "Backup automático ligado" : "Backup automático desligado" }),
      el("p", { className: "muted", textContent: data.enabled
        ? `Confere as pastas marcadas a cada ${intervalLabel(data.intervalMin)} e envia só o que é novo ou foi alterado.`
        : "Ligue para o InfiniteDrive enviar sozinho as pastas marcadas abaixo." })
    ),
    toggle
  );

  // pastas
  const libs = el("div", { className: "pcb-libs" }, ...data.libraries.map((l) => {
    const est = pcbEstimate?.[l.key];
    const info = !l.exists ? "Pasta não encontrada neste PC"
      : !est ? "calculando..."
      : !est.total ? "pasta vazia"
      : est.count ? `${est.count} arquivo(s) para enviar · ${formatSize(est.size)}`
      : "✓ tudo enviado";
    return el("label", { className: `pcb-lib${l.selected ? " on" : ""}${l.exists ? "" : " off"}`, title: `${l.path || ""}\n${info}` },
      el("input", { type: "checkbox", checked: l.selected, disabled: !l.exists, onchange: (e) => {
        e.target.checked ? sel.add(l.key) : sel.delete(l.key);
        save({ libraries: [...sel], ...(sel.size ? {} : { enabled: false }) });
      } }),
      el("span", { className: "pcb-ico", textContent: l.icon }),
      el("div", { className: "pcb-text" },
        el("b", { textContent: l.label }),
        el("small", { className: "muted", textContent: l.path || "" }),
        el("small", { className: "pcb-est", textContent: info })
      )
    );
  }));

  // frequência
  const interval = el("select", { onchange: (e) => save({ intervalMin: Number(e.target.value) }) },
    ...data.intervals.map((m) => el("option", { value: m, textContent: `A cada ${intervalLabel(m)}`, selected: m === data.intervalMin }))
  );

  // situação
  let statusBox;
  if (st.running) {
    const overall = st.bytesTotal ? st.bytesDone / st.bytesTotal : 0;
    statusBox = el("div", { className: "pcb-status running" },
      el("b", { textContent: st.phase === "scan" ? "🔍 Procurando arquivos novos..." : `⬆️ Enviando ${st.done + 1} de ${st.total}` }),
      st.current ? el("div", { className: "muted pcb-current", textContent: `${st.current} · ${Math.round(st.currentProgress * 100)}%` }) : null,
      st.total ? el("div", { className: "bar" }, el("i", { style: `width:${Math.max(2, overall * 100)}%` })) : null,
      st.total ? el("small", { className: "muted", textContent: `${formatSize(st.bytesDone)} de ${formatSize(st.bytesTotal)}` }) : null
    );
  } else {
    const r = st.lastResult;
    const lines = [];
    if (data.lastRunAt) lines.push(`Última verificação: ${formatDate(data.lastRunAt)}`);
    if (r) {
      const parts = [];
      if (r.uploaded) parts.push(`${r.uploaded} novo(s)`);
      if (r.updated) parts.push(`${r.updated} atualizado(s)`);
      if (r.failed) parts.push(`${r.failed} com erro`);
      lines.push(r.stopped ? "Parado por você" : parts.length ? parts.join(" · ") : "Nada novo para enviar ✓");
    }
    statusBox = el("div", { className: "pcb-status" },
      el("b", { textContent: data.lastRunAt ? "✓ Backup em dia" : "Nenhum backup feito ainda" }),
      ...lines.map((t) => el("div", { className: "muted", textContent: t })),
      st.lastError ? el("div", { className: "pcb-error", textContent: `⚠️ ${st.lastError}` }) : null
    );
  }

  const actions = el("div", { className: "pcb-actions" },
    st.running
      ? el("button", { className: "btn", textContent: "⏸ Parar", onclick: async () => { await api("/api/pcbackup/stop", { method: "POST" }); toast("Parando depois do arquivo atual..."); } })
      : el("button", { className: "btn primary", textContent: "⬆️ Fazer backup agora", disabled: !sel.size, onclick: async () => {
          try {
            await api("/api/pcbackup/run", { method: "POST" });
            setTimeout(loadPcb, 500);
          } catch (err) {
            toast(err.message, "error");
          }
        } }),
    data.rootFolderId ? el("button", { className: "btn", textContent: "📂 Ver arquivos na nuvem", onclick: () => openFolder(data.rootFolderId) }) : null,
    el("label", { className: "pcb-interval" }, "Frequência ", interval)
  );

  const note = el("p", { className: "muted pcb-note" },
    "Funciona enquanto o InfiniteDrive estiver aberto. Arquivos apagados do PC continuam na nuvem. Quando um arquivo muda, a versão antiga vai para a Lixeira por 30 dias. Os arquivos vão para a pasta ",
    el("b", { textContent: data.root }), "."
  );

  box.replaceChildren(head, statusBox, actions, el("h4", { textContent: "Pastas para guardar" }), libs, note);
  $("#pcb-dot").textContent = st.running ? "⬆️" : data.enabled ? "●" : "";
}

function intervalLabel(m) {
  return m < 60 ? `${m} min` : m === 60 ? "1 hora" : m < 1440 ? `${m / 60} horas` : "1 dia";
}

// Excluir = mandar para a lixeira (dá para desfazer)
async function deleteItems(keys) {
  if (state.view === "trash") return purgeItems(keys);
  const items = keys.map(itemByKey).filter((x) => x.item);
  if (!items.length) return;
  const batches = [];
  for (const { type, item } of items) {
    try {
      const r = await api(`/api/${type}s/${item.id}`, { method: "DELETE" });
      batches.push(...(r.batches || []));
    } catch (err) {
      toast(`${item.name}: ${err.message}`, "error");
    }
  }
  state.selected.clear();
  load();
  if (batches.length) {
    const label = items.length > 1 ? `${items.length} itens movidos` : `"${items[0].item.name}" movido`;
    toast(`🗑️ ${label} para a lixeira`, "", {
      label: "Desfazer",
      fn: async () => {
        await api("/api/trash/restore", { method: "POST", body: { batches } });
        toast("Restaurado ↩️");
        load();
      },
    });
  }
}

const batchesOf = (keys) => [...new Set(keys.map(itemByKey).filter((x) => x.item).map((x) => x.item.trashBatch))];

async function restoreItems(keys) {
  await api("/api/trash/restore", { method: "POST", body: { batches: batchesOf(keys) } });
  toast(`↩️ ${keys.length > 1 ? `${keys.length} itens restaurados` : "Restaurado"}`);
  state.selected.clear();
  load();
}

async function purgeItems(keys) {
  const items = keys.map(itemByKey).filter((x) => x.item);
  const label = items.length > 1 ? `${items.length} itens` : `"${items[0].item.name}"`;
  const ok = await ask({
    title: `Excluir ${label} para sempre?`,
    text: "Isso apaga os arquivos do Telegram também.\nNão dá para desfazer.",
    okText: "Excluir para sempre",
    danger: true,
  });
  if (!ok) return;
  try {
    await api("/api/trash/purge", { method: "POST", body: { batches: batchesOf(keys) } });
    toast("Excluído para sempre");
  } catch (err) {
    toast(err.message, "error");
  }
  state.selected.clear();
  load();
}

$("#empty-trash").addEventListener("click", async () => {
  const n = state.data?.stats?.trash?.count || 0;
  if (!n) return toast("A lixeira já está vazia");
  const ok = await ask({
    title: "Esvaziar a lixeira?",
    text: `${n} item(ns) (${formatSize(state.data.stats.trash.size)}) serão apagados do Telegram para sempre.\nNão dá para desfazer.`,
    okText: "Esvaziar lixeira",
    danger: true,
  });
  if (!ok) return;
  try {
    await api("/api/trash/empty", { method: "POST" });
    toast("Lixeira esvaziada");
  } catch (err) {
    toast(err.message, "error");
  }
  load();
});

$("#selection-bar").addEventListener("click", (e) => {
  const action = e.target.closest("[data-bulk]")?.dataset.bulk;
  if (!action) return;
  const keys = [...state.selected];
  if (action === "clear") {
    state.selected.clear();
    updateSelectionUI();
  } else if (action === "download") bulkDownload(keys);
  else if (action === "move") moveItems(keys);
  else if (action === "favorite") setFavorite(keys, true);
  else if (action === "delete") deleteItems(keys);
  else if (action === "restore") restoreItems(keys);
  else if (action === "purge") purgeItems(keys);
});

async function newFolder() {
  if (state.view !== "folder" || state.query) openFolder(state.folderId);
  const name = await ask({ title: "Nova pasta", input: "", okText: "Criar" });
  if (!name) return;
  try {
    await api("/api/folders", { method: "POST", body: { name, parentId: state.folderId } });
    toast(`Pasta "${name}" criada 📁`);
    load();
  } catch (err) {
    toast(err.message, "error");
  }
}

// =============================================================
//  Arrastar: mover itens e enviar arquivos do PC
// =============================================================
function makeDropTarget(node, folderId) {
  node.addEventListener("dragover", (e) => {
    e.preventDefault();
    e.stopPropagation();
    node.classList.add("drop-over");
    $("#dropzone").classList.add("hidden");
  });
  node.addEventListener("dragleave", () => node.classList.remove("drop-over"));
  node.addEventListener("drop", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    node.classList.remove("drop-over");
    dragDepth = 0;
    $("#dropzone").classList.add("hidden");
    const internal = e.dataTransfer.getData("application/x-infinitedrive");
    if (internal) {
      const keys = JSON.parse(internal).filter((k) => k !== `folder:${folderId}`);
      if (keys.length) moveItems(keys, folderId || "root");
    } else if (e.dataTransfer.types.includes("Files")) {
      enqueue(await entriesFromDrop(e.dataTransfer), folderId);
    }
  });
}
makeDropTarget($('#nav [data-view="folder"]'), null);

let dragDepth = 0;
const isExternalDrag = (e) => e.dataTransfer.types.includes("Files") && !e.dataTransfer.types.includes("application/x-infinitedrive");
window.addEventListener("dragenter", (e) => {
  if (!isExternalDrag(e) || $("#drive").classList.contains("hidden")) return;
  dragDepth++;
  $("#drop-target").textContent = `em ${uploadTargetName()}`;
  $("#dropzone").classList.remove("hidden");
});
window.addEventListener("dragleave", (e) => {
  if (!isExternalDrag(e)) return;
  if (--dragDepth <= 0) {
    dragDepth = 0;
    $("#dropzone").classList.add("hidden");
  }
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", async (e) => {
  e.preventDefault();
  dragDepth = 0;
  $("#dropzone").classList.add("hidden");
  if (isExternalDrag(e) && !$("#drive").classList.contains("hidden")) {
    enqueue(await entriesFromDrop(e.dataTransfer), uploadFolderId());
  }
});

const uploadFolderId = () => (state.view === "folder" && !state.query ? state.folderId : null);
function uploadTargetName() {
  const id = uploadFolderId();
  if (!id) return "Minha nuvem";
  const last = state.data?.path?.[state.data.path.length - 1];
  return last ? last.name : "Minha nuvem";
}

// lê arquivos e pastas arrastados do Windows (mantendo a estrutura)
async function entriesFromDrop(dt) {
  const items = [...(dt.items || [])].map((i) => i.webkitGetAsEntry && i.webkitGetAsEntry()).filter(Boolean);
  if (!items.length) return [...dt.files].map((file) => ({ file }));
  const out = [];
  const walk = async (entry, prefix) => {
    if (entry.isFile) {
      const file = await new Promise((res, rej) => entry.file(res, rej));
      out.push({ file, relPath: prefix ? `${prefix}/${file.name}` : null });
    } else if (entry.isDirectory) {
      const reader = entry.createReader();
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      let batch;
      do {
        batch = await new Promise((res, rej) => reader.readEntries(res, rej));
        for (const child of batch) await walk(child, path);
      } while (batch.length);
    }
  };
  for (const entry of items) await walk(entry, "");
  return out;
}

// =============================================================
//  Envio de arquivos
// =============================================================
$("#new-btn").addEventListener("click", (e) => {
  e.stopPropagation();
  $("#new-menu").classList.toggle("hidden");
});
$("#new-menu").addEventListener("click", (e) => {
  const action = e.target.closest("[data-new]")?.dataset.new;
  $("#new-menu").classList.add("hidden");
  if (action === "files") $("#file-input").click();
  if (action === "folder-upload") $("#folder-input").click();
  if (action === "folder") newFolder();
});
$("#file-input").addEventListener("change", (e) => {
  enqueue([...e.target.files].map((file) => ({ file })), uploadFolderId());
  e.target.value = "";
});
$("#folder-input").addEventListener("change", (e) => {
  enqueue([...e.target.files].map((file) => ({ file, relPath: file.webkitRelativePath })), uploadFolderId());
  e.target.value = "";
});

$("#uploads-close").addEventListener("click", () => {
  if (state.uploading) return toast("Aguarde os envios terminarem");
  $("#uploads").classList.add("hidden");
  $("#uploads-list").replaceChildren();
  state.uploadStats = { done: 0, total: 0, failed: 0 };
});
$("#uploads-min").addEventListener("click", () => {
  $("#uploads").classList.toggle("min");
  $("#uploads-min").textContent = $("#uploads").classList.contains("min") ? "▴" : "▾";
});

async function enqueue(entries, baseFolderId) {
  if (!entries.length) return;
  const withFolders = entries.some((e) => e.relPath && e.relPath.includes("/"));
  let allFolders = null;
  if (withFolders) {
    allFolders = await api("/api/folders");
    toast("Criando as pastas...");
  }
  const cache = new Map();
  async function ensurePath(parts) {
    let parent = baseFolderId || null;
    for (const name of parts) {
      const key = `${parent}/${name}`;
      if (!cache.has(key)) {
        let f = allFolders.find((x) => x.name === name && (x.parentId || null) === parent);
        if (!f) {
          f = await api("/api/folders", { method: "POST", body: { name, parentId: parent } });
          allFolders.push(f);
        }
        cache.set(key, f.id);
      }
      parent = cache.get(key);
    }
    return parent;
  }

  $("#uploads").classList.remove("hidden", "min");
  for (const { file, relPath } of entries) {
    let folderId = baseFolderId || null;
    if (relPath && relPath.includes("/")) folderId = await ensurePath(relPath.split("/").slice(0, -1));
    const bar = el("div");
    const status = el("div", { className: "up-status", textContent: "Na fila..." });
    const box = el(
      "div",
      { className: "up" },
      el("span", { className: "up-ico", textContent: iconFor(file) }),
      el("div", { className: "up-main" }, el("div", { className: "up-name", textContent: file.name, title: file.name }), el("div", { className: "bar" }, bar), status)
    );
    $("#uploads-list").append(box);
    state.queue.push({ file, folderId, ui: { bar, status, box } });
    state.uploadStats.total++;
  }
  if (withFolders) load();
  updateUploadTitle();
  processQueue();
}

function updateUploadTitle() {
  const { done, total, failed } = state.uploadStats;
  const finished = done + failed;
  $("#uploads-title").textContent =
    finished < total ? `Enviando ${finished + 1} de ${total}...` : `✅ ${done} envio${done === 1 ? "" : "s"} concluído${done === 1 ? "" : "s"}${failed ? ` · ${failed} com erro` : ""}`;
}

async function processQueue() {
  if (state.uploading) return;
  state.uploading = true;
  while (state.queue.length) {
    const job = state.queue.shift();
    try {
      const record = await uploadOne(job);
      job.ui.box.classList.add("done");
      job.ui.status.textContent = `Salvo na nuvem · ${formatSize(job.file.size)}`;
      job.ui.bar.style.width = "100%";
      state.uploadStats.done++;
      thumbFromLocal(job.file, record);
      load();
    } catch (err) {
      job.ui.box.classList.add("error");
      job.ui.status.textContent = `❌ ${err.message}`;
      state.uploadStats.failed++;
    }
    updateUploadTitle();
  }
  state.uploading = false;
}

function uploadOne({ file, folderId, ui }) {
  return new Promise((resolve, reject) => {
    const jobId = Math.random().toString(36).slice(2);
    const params = new URLSearchParams({ job: jobId, name: file.name, folder: folderId || "root" });
    const xhr = new XMLHttpRequest();
    let poll;

    // Etapa 1: navegador -> servidor local (0% a 10%)
    xhr.upload.onprogress = (e) => {
      if (!e.lengthComputable) return;
      ui.bar.style.width = `${(e.loaded / e.total) * 10}%`;
      ui.status.textContent = `Preparando... ${Math.round((e.loaded / e.total) * 100)}%`;
    };
    // Etapa 2: servidor -> Telegram (10% a 100%), com velocidade e tempo restante
    xhr.upload.onload = () => {
      ui.status.textContent = "Enviando ao Telegram...";
      let last = { p: 0, t: Date.now() };
      let speed = 0;
      poll = setInterval(async () => {
        try {
          const { progress } = await api(`/api/jobs/${jobId}`);
          const now = Date.now();
          const inst = ((progress - last.p) * file.size) / ((now - last.t) / 1000);
          if (inst > 0) speed = speed ? speed * 0.7 + inst * 0.3 : inst;
          last = { p: progress, t: now };
          ui.bar.style.width = `${10 + progress * 90}%`;
          const eta = speed ? formatTime(((1 - progress) * file.size) / speed) : "";
          ui.status.textContent = `${Math.round(progress * 100)}% · ${formatSize(progress * file.size)} de ${formatSize(file.size)}${speed ? ` · ${formatSize(speed)}/s` : ""}${eta ? ` · faltam ${eta}` : ""}`;
        } catch {}
      }, 800);
    };
    xhr.onload = () => {
      clearInterval(poll);
      let data = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300) resolve(data);
      else reject(new Error(data.error || `Erro ${xhr.status}`));
    };
    xhr.onerror = () => {
      clearInterval(poll);
      reject(new Error("Falha de conexão com o servidor"));
    };

    const form = new FormData();
    form.append("file", file);
    xhr.open("POST", `/api/upload?${params}`);
    xhr.send(form);
  });
}

window.addEventListener("beforeunload", (e) => {
  if (state.uploading) {
    e.preventDefault();
    e.returnValue = "";
  }
});

// =============================================================
//  Miniaturas (feitas no navegador e guardadas no servidor)
// =============================================================
function makeThumb(src, kind) {
  return new Promise((resolve, reject) => {
    let media;
    const timer = setTimeout(() => finish(new Error("tempo esgotado")), 25000);
    function finish(err, blob) {
      clearTimeout(timer);
      if (media && kind === "video") {
        media.removeAttribute("src");
        media.load();
      }
      err ? reject(err) : resolve(blob);
    }
    function draw(w, h) {
      if (!w || !h) return finish(new Error("sem imagem"));
      const scale = Math.min(1, 480 / Math.max(w, h));
      const c = document.createElement("canvas");
      c.width = Math.round(w * scale);
      c.height = Math.round(h * scale);
      c.getContext("2d").drawImage(media, 0, 0, c.width, c.height);
      c.toBlob((b) => (b ? finish(null, b) : finish(new Error("falha"))), "image/jpeg", 0.8);
    }
    if (kind === "image") {
      media = new Image();
      media.onload = () => draw(media.naturalWidth, media.naturalHeight);
      media.onerror = () => finish(new Error("imagem inválida"));
      media.src = src;
    } else {
      media = document.createElement("video");
      media.muted = true;
      media.playsInline = true;
      media.preload = "auto";
      media.onloadedmetadata = () => (media.currentTime = Math.min(2, (media.duration || 3) / 3));
      media.onseeked = () => draw(media.videoWidth, media.videoHeight);
      media.onerror = () => finish(new Error("vídeo não suportado"));
      media.src = src;
    }
  });
}

async function saveThumb(file, blob) {
  const res = await fetch(`/api/files/${file.id}/thumb`, { method: "POST", headers: { "Content-Type": "image/jpeg" }, body: blob });
  if (!res.ok) return;
  file.hasThumb = true;
  file.thumbV = Date.now();
  state.data?.files.filter((f) => f.id === file.id).forEach((f) => Object.assign(f, { hasThumb: true, thumbV: file.thumbV }));
  $$(`[data-thumb-for="${file.id}"]`).forEach((box) => fillThumb(box, file));
}

async function thumbFromLocal(localFile, record) {
  const kind = kindOfFile(record);
  if (!record.id || !["image", "video"].includes(kind)) return;
  state.thumbTried.add(record.id);
  const url = URL.createObjectURL(localFile);
  try {
    await saveThumb(record, await makeThumb(url, kind));
  } catch {}
  URL.revokeObjectURL(url);
}

// miniaturas de arquivos antigos: gera uma de cada vez, a partir do Telegram
const thumbQueue = [];
let thumbBusy = false;
function queueThumb(f) {
  if (!["image", "video"].includes(f.kind) || state.thumbTried.has(f.id)) return;
  if (f.kind === "image" && f.size > 25 * MB) return;
  state.thumbTried.add(f.id);
  thumbQueue.push(f);
  runThumbQueue();
}
async function runThumbQueue() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const f = thumbQueue.shift();
    try {
      await saveThumb(f, await makeThumb(`/api/files/${f.id}/stream`, f.kind));
    } catch {}
  }
  thumbBusy = false;
}

// =============================================================
//  Prévia
// =============================================================
function openPreview(file) {
  state.preview = state.shownFiles.findIndex((f) => f.id === file.id);
  if (state.preview < 0) {
    state.shownFiles = [file];
    state.preview = 0;
  }
  showPreview();
}

function showPreview() {
  const file = state.shownFiles[state.preview];
  if (!file) return;
  const url = `/api/files/${file.id}/stream`;
  const body = $("#preview-body");
  $("#preview-icon").textContent = iconFor(file);
  $("#preview-title").textContent = file.name;
  $("#preview-meta").textContent = `${formatSize(file.size)} · ${formatDate(file.createdAt)} · ${file.location || "/"}  (${state.preview + 1} de ${state.shownFiles.length})`;
  $("#preview-download").href = `${url}?download=1`;
  $("#preview-fav").textContent = file.favorite ? "⭐" : "☆";
  $("#preview-prev").disabled = state.preview === 0;
  $("#preview-next").disabled = state.preview >= state.shownFiles.length - 1;
  body.replaceChildren();

  const ext = extOf(file.name);
  if (file.kind === "image") body.append(el("img", { src: url, alt: file.name }));
  else if (file.kind === "video") body.append(el("video", { src: url, controls: true, autoplay: true }));
  else if (file.kind === "audio") {
    body.append(el("div", { className: "audio-card" }, el("div", { className: "disc", textContent: "🎵" }), el("b", { textContent: file.name }), el("audio", { src: url, controls: true, autoplay: true })));
  } else if (ext === "pdf") body.append(el("iframe", { src: url }));
  else if ((file.mime || "").startsWith("text/") || ["txt", "md", "json", "js", "css", "csv", "log", "html", "xml", "py", "ini"].includes(ext)) {
    if (file.size < 2 * MB) {
      const pre = el("pre", { textContent: "Carregando..." });
      body.append(pre);
      fetch(url).then((r) => r.text()).then((t) => (pre.textContent = t));
    } else noPreview(body, file);
  } else noPreview(body, file);

  $("#preview").classList.remove("hidden");
}

function noPreview(body, file) {
  body.append(
    el(
      "div",
      { className: "no-preview" },
      el("div", { className: "big", textContent: iconFor(file) }),
      el("b", { textContent: file.name }),
      el("span", { textContent: "Sem prévia para este tipo de arquivo." }),
      el("button", { className: "btn primary", textContent: `⬇️ Baixar (${formatSize(file.size)})`, onclick: () => download(file) })
    )
  );
}

function closePreview() {
  $("#preview").classList.add("hidden");
  $("#preview-body").replaceChildren();
  state.preview = -1;
}
function stepPreview(d) {
  const next = state.preview + d;
  if (next >= 0 && next < state.shownFiles.length) {
    state.preview = next;
    showPreview();
  }
}
$("#preview-close").addEventListener("click", closePreview);
$("#preview-prev").addEventListener("click", () => stepPreview(-1));
$("#preview-next").addEventListener("click", () => stepPreview(1));
$("#preview-fav").addEventListener("click", async () => {
  const f = state.shownFiles[state.preview];
  f.favorite = !f.favorite;
  $("#preview-fav").textContent = f.favorite ? "⭐" : "☆";
  await api(`/api/files/${f.id}`, { method: "PATCH", body: { favorite: f.favorite } }).catch(() => {});
  toast(f.favorite ? "Adicionado aos favoritos ⭐" : "Removido dos favoritos");
  load();
});
$("#preview").addEventListener("click", (e) => {
  if (e.target.id === "preview-body" || e.target.id === "preview") closePreview();
});

// =============================================================
//  Atalhos de teclado
// =============================================================
document.addEventListener("keydown", (e) => {
  const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName);
  if (!$("#dialog").classList.contains("hidden")) {
    if (e.key === "Escape") $("#dialog-cancel").click();
    return;
  }
  if (!$("#preview").classList.contains("hidden")) {
    if (e.key === "Escape") closePreview();
    if (e.key === "ArrowLeft") stepPreview(-1);
    if (e.key === "ArrowRight") stepPreview(1);
    return;
  }
  if (typing || $("#drive").classList.contains("hidden")) return;
  if (e.key === "Escape") {
    hideContextMenu();
    state.selected.clear();
    updateSelectionUI();
  } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "a") {
    e.preventDefault();
    orderedKeys().forEach((k) => state.selected.add(k));
    updateSelectionUI();
  } else if (e.key === "Delete" && state.selected.size) {
    deleteItems([...state.selected]);
  } else if (e.key === "F2" && state.selected.size === 1) {
    renameItem([...state.selected][0]);
  } else if (e.key === "/" ) {
    e.preventDefault();
    $("#search").focus();
  }
});

// =============================================================
//  Barra superior e menu lateral
// =============================================================
$("#nav").addEventListener("click", (e) => {
  const view = e.target.closest("[data-view]")?.dataset.view;
  if (view) setView(view);
});

let searchTimer;
$("#search").addEventListener("input", (e) => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => {
    state.query = e.target.value.trim();
    state.selected.clear();
    load();
  }, 300);
});

$("#sort").addEventListener("change", (e) => {
  state.sort = e.target.value;
  localStorage.setItem("id-sort", state.sort);
  render();
});

function applyLayoutButtons() {
  $("#view-grid").classList.toggle("on", state.layout === "grid");
  $("#view-list").classList.toggle("on", state.layout === "list");
}
function setLayout(layout) {
  state.layout = layout;
  localStorage.setItem("id-layout", layout);
  applyLayoutButtons();
  if (state.data) render();
}
$("#view-grid").addEventListener("click", () => setLayout("grid"));
$("#view-list").addEventListener("click", () => setLayout("list"));

function applyThemeIcon() {
  $("#theme-toggle").textContent = document.documentElement.dataset.theme === "dark" ? "🌙" : "☀️";
}
$("#theme-toggle").addEventListener("click", () => {
  const next = document.documentElement.dataset.theme === "dark" ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  localStorage.setItem("id-theme", next);
  applyThemeIcon();
});
applyThemeIcon();

function closeSidebar() {
  $("#drive").classList.remove("menu-open");
}
$("#menu-toggle").addEventListener("click", () => $("#drive").classList.toggle("menu-open"));
$("#sidebar-backdrop").addEventListener("click", closeSidebar);

// =============================================================
//  Início
// =============================================================
(async function init() {
  try {
    const status = await api("/api/status");
    if (status.loggedIn) return enterDrive(status.user);
    $("#login").classList.remove("hidden");
    const form = $("#step-phone");
    if (status.apiId) form.apiId.value = status.apiId;
    if (status.hasApiHash) form.apiHash.placeholder = "(já salvo — deixe em branco para manter)";
    if (status.builtInKeys) {
      // .exe com chaves embutidas: só o telefone é obrigatório
      $("#easy-hint").classList.remove("hidden");
      $("#api-box").open = !!status.apiId;
    } else {
      // código-fonte: cada um usa as próprias chaves
      $("#api-box").open = true;
      $("#api-box summary").innerHTML = "Chaves de API do Telegram";
      form.apiId.required = !status.apiId;
      form.apiHash.required = !status.hasApiHash;
    }
    showStep("#step-phone");
  } catch {
    document.body.textContent = "Não foi possível falar com o servidor do InfiniteDrive. Ele está rodando?";
  }
})();
