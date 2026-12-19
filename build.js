// =============================================================
//  Gera o dist/InfiniteDrive.exe (um arquivo só, sem precisar de Node.js)
//
//  Uso:  npm run build
//
//  Chaves de API embutidas (opcional): o .exe usa as chaves das variáveis
//  INFINITEDRIVE_API_ID e INFINITEDRIVE_API_HASH ou, se não existirem, as do
//  seu data/config.json. Assim quem baixar o .exe só precisa do telefone.
//  As chaves NUNCA vão para o código-fonte, só para dentro do .exe.
// =============================================================
const fs = require("fs");
const path = require("path");
const { execFileSync } = require("child_process");
const esbuild = require("esbuild");

let apiId = process.env.INFINITEDRIVE_API_ID || "";
let apiHash = process.env.INFINITEDRIVE_API_HASH || "";
if (!apiId || !apiHash) {
  try {
    const cfg = JSON.parse(fs.readFileSync(path.join(__dirname, "data", "config.json"), "utf8"));
    apiId = apiId || cfg.apiId || "";
    apiHash = apiHash || cfg.apiHash || "";
  } catch {}
}
console.log(apiId && apiHash ? "🔑 Chaves de API embutidas no .exe" : "⚠️  Sem chaves embutidas: cada usuário vai digitar as próprias");

fs.mkdirSync(path.join(__dirname, "build"), { recursive: true });
fs.mkdirSync(path.join(__dirname, "dist"), { recursive: true });

esbuild.buildSync({
  entryPoints: [path.join(__dirname, "server.js")],
  bundle: true,
  platform: "node",
  target: "node22",
  outfile: path.join(__dirname, "build", "bundle.js"),
  logLevel: "warning",
  define: {
    "process.env.INFINITEDRIVE_API_ID": JSON.stringify(String(apiId)),
    "process.env.INFINITEDRIVE_API_HASH": JSON.stringify(String(apiHash)),
  },
});
console.log("📦 Código empacotado em build/bundle.js");

execFileSync(process.execPath, ["--build-sea", "sea-config.json"], { cwd: __dirname, stdio: "inherit" });
const size = fs.statSync(path.join(__dirname, "dist", "InfiniteDrive.exe")).size;
console.log(`✅ Pronto: dist/InfiniteDrive.exe (${(size / 1024 / 1024).toFixed(1)} MB)`);
