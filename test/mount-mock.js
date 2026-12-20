// Monta a unidade com o servidor de teste (test/dav-mock.js), do mesmo jeito que o aplicativo.
// Uso: node test/mount-mock.js   (Ctrl+C desmonta)
const path = require("path");
const os = require("os");
const { createDrive } = require("../electron/drive");

const fakeServer = {
  davInfo: () => ({ url: "http://127.0.0.1:3199/dav", user: "infinite", pass: "teste" }),
  isLoggedIn: () => true,
};
const dir = path.join(os.tmpdir(), "infinite-mount-test");
const drive = createDrive({
  app: { getPath: () => dir },
  getServer: () => fakeServer,
  dataDir: dir,
  onChange: (s) => console.log("estado:", JSON.stringify(s)),
});
(async () => {
  const st = await drive.setEnabled(true);
  console.log(st.mounted ? `MONTADA em ${st.letter}:` : `FALHOU: ${st.lastError}`);
})();
const bye = async () => {
  await drive.stop({ waitUploadsMs: 5000 });
  console.log("desmontada");
  process.exit(0);
};
process.on("SIGINT", bye);
process.on("SIGTERM", bye);
// para testes automáticos: desmonta sozinho depois de N segundos
if (process.argv[2]) setTimeout(bye, Number(process.argv[2]) * 1000);
