// =============================================================
//  Gera o instalador do aplicativo: dist/InfiniteDrive-Setup-<versão>.exe
//
//  Uso:  npm run build:app
//
//  Como no build.js, as chaves de API vêm das variáveis INFINITEDRIVE_API_ID /
//  INFINITEDRIVE_API_HASH ou do seu data/config.json, e vão só para dentro do
//  aplicativo, nunca para o código-fonte.
// =============================================================
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");
const builder = require("electron-builder");

let apiId = process.env.INFINITEDRIVE_API_ID || "";
let apiHash = process.env.INFINITEDRIVE_API_HASH || "";
if (!apiId || !apiHash) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "config.json"), "utf8"));
    apiId = apiId || cfg.apiId || "";
    apiHash = apiHash || cfg.apiHash || "";
  } catch {}
}
console.log(apiId && apiHash ? "🔑 Chaves de API embutidas no aplicativo" : "⚠️  Sem chaves embutidas: cada usuário vai digitar as próprias");

// 1) o servidor vira um arquivo só, com as chaves (sem precisar de node_modules no app)
esbuild.buildSync({
  entryPoints: [path.join(__dirname, "server.js")],
  bundle: true,
  platform: "node",
  target: "node22",
  outfile: path.join(__dirname, "build", "app-server.js"),
  external: ["electron"],
  logLevel: "warning",
  define: {
    "process.env.INFINITEDRIVE_API_ID": JSON.stringify(String(apiId)),
    "process.env.INFINITEDRIVE_API_HASH": JSON.stringify(String(apiHash)),
  },
});
console.log("📦 Servidor empacotado em build/app-server.js");

// 2) o rclone, que monta a unidade "Infinite" no Explorador (vai em resources/tools)
require("child_process").execFileSync(process.execPath, [path.join(__dirname, "scripts", "baixar-rclone.js")], { stdio: "inherit" });

// 3) o instalador
builder
  .build({
    targets: builder.Platform.WINDOWS.createTarget("nsis", builder.Arch.x64),
    config: {
      appId: "com.infinitedrive.app",
      productName: "InfiniteDrive",
      copyright: "InfiniteDrive · MIT",
      directories: { output: "dist", buildResources: "assets" },
      files: ["electron/**", "build/app-server.js", "public/**", "assets/icon.png", "package.json", "!node_modules/**"],
      asar: true,
      extraResources: [{ from: "vendor/rclone.exe", to: "tools/rclone.exe" }],
      npmRebuild: false, // o servidor já vai empacotado: nada de node_modules no app
      nodeGypRebuild: false,
      win: { icon: "assets/icon.png", target: "nsis" },
      nsis: {
        oneClick: true,
        perMachine: false, // instala só para o usuário: não pede administrador
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: "InfiniteDrive",
        runAfterFinish: true,
        deleteAppDataOnUninstall: false, // desinstalar não apaga login nem pastas
        artifactName: "InfiniteDrive-Setup-${version}.exe",
      },
    },
  })
  .then((files) => {
    const setup = files.find((f) => f.endsWith(".exe"));
    const size = fs.statSync(setup).size;
    console.log(`✅ Pronto: ${path.relative(__dirname, setup)} (${(size / 1024 / 1024).toFixed(1)} MB)`);
  })
  .catch((err) => {
    console.error("❌ Falhou:", err.message);
    process.exit(1);
  });
