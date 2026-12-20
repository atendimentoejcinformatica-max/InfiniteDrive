// =============================================================
//  Baixa o rclone.exe (site oficial, rclone.org) para vendor/rclone.exe.
//  Ele monta a unidade "Infinite" no Explorador e vai junto no instalador.
//  Confere o SHA-256 publicado pelo próprio rclone antes de usar.
//
//  Uso:  node scripts/baixar-rclone.js   (o build:app chama sozinho)
// =============================================================
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..");
const VENDOR = path.join(ROOT, "vendor");
const OUT = path.join(VENDOR, "rclone.exe");
const BASE = "https://downloads.rclone.org";

async function get(url) {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function main() {
  if (fs.existsSync(OUT) && !process.argv.includes("--force")) {
    console.log(`✔ rclone já está em ${path.relative(ROOT, OUT)}`);
    return;
  }
  fs.mkdirSync(VENDOR, { recursive: true });
  const version = (await get(`${BASE}/version.txt`)).toString("utf8").trim().split(/\s+/).pop(); // "rclone v1.xx.x"
  const zipName = `rclone-${version}-windows-amd64.zip`;
  console.log(`⬇️  Baixando ${zipName}...`);
  const zip = await get(`${BASE}/${version}/${zipName}`);
  const sums = (await get(`${BASE}/${version}/SHA256SUMS`)).toString("utf8");
  const line = sums.split(/\r?\n/).find((l) => l.trim().endsWith(zipName));
  const expected = line && /[a-f0-9]{64}/i.exec(line)?.[0];
  const actual = crypto.createHash("sha256").update(zip).digest("hex");
  if (!expected || expected.toLowerCase() !== actual) throw new Error("SHA-256 do rclone não confere: download recusado");

  const tmpDir = fs.mkdtempSync(path.join(require("os").tmpdir(), "rclone-"));
  const zipPath = path.join(tmpDir, zipName);
  fs.writeFileSync(zipPath, zip);
  execFileSync("tar", ["-xf", zipPath, "-C", tmpDir], { stdio: "ignore" });
  const exe = path.join(tmpDir, zipName.replace(/\.zip$/, ""), "rclone.exe");
  fs.copyFileSync(exe, OUT);
  fs.rmSync(tmpDir, { recursive: true, force: true });
  console.log(`✔ ${version} salvo em ${path.relative(ROOT, OUT)} (SHA-256 conferido)`);
}

main().catch((err) => {
  console.error("❌ Não deu para baixar o rclone:", err.message);
  process.exit(1);
});
