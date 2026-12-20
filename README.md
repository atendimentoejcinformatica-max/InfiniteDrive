# ☁️ InfiniteDrive — sua nuvem ilimitada no Telegram

O InfiniteDrive é uma nuvem pessoal que roda no seu PC e guarda os arquivos na sua própria conta do Telegram
(nas **Mensagens Salvas**). Você organiza tudo em pastas pelo navegador, com prévia de fotos, vídeos,
músicas e PDFs.

- Espaço praticamente ilimitado (o Telegram não cobra pelo armazenamento)
- Arquivos de **qualquer tamanho**: acima de 2 GB (limite do Telegram) o InfiniteDrive divide em partes
  sozinho e junta tudo de novo ao baixar ou assistir
- Miniaturas de fotos e vídeos, modo grade ou lista, tema claro e escuro
- Pastas, favoritos, busca, categorias (Fotos, Vídeos, Músicas, Documentos) e Recentes
- Envie arquivos ou pastas inteiras arrastando para a janela, com velocidade e tempo restante
- Vídeos com avanço e retrocesso (streaming direto do Telegram)
- Backup automático: formatou o PC, é só fazer login de novo
- **💻 Backup do PC**: envia sozinho a Área de Trabalho, Documentos, Imagens, Músicas, Vídeos e Downloads
- **🗑️ Lixeira**: o que você exclui fica 30 dias guardado e dá para restaurar
- Roda só no seu computador: ninguém de fora acessa

## ⬇️ Como instalar (Windows)

1. Vá em **[Releases](../../releases/latest)** e baixe o **`InfiniteDrive-Setup-x.x.x.exe`**.
2. Dê dois cliques nele. Ele instala sozinho (não pede administrador), cria atalhos na Área de Trabalho e no
   menu Iniciar e já abre o InfiniteDrive.
3. Digite o número do seu Telegram com **+55** e o DDD (ex.: `+5511999999999`) e o código que chegar no app.

Pronto! Arraste arquivos para a janela e eles vão para a sua nuvem.

> **O Windows mostrou "O Windows protegeu o computador"?** Isso aparece com programas novos que ainda não
> são assinados digitalmente. Clique em **Mais informações** → **Executar assim mesmo**.

- **Fechar a janela não fecha o InfiniteDrive**: ele continua no ícone ☁️ perto do relógio (assim o Backup do
  PC segue funcionando). Para fechar de vez, clique com o botão direito no ícone → **Sair**.
- No mesmo ícone dá para ligar **Iniciar com o Windows**.
- Para desinstalar: **Configurações → Aplicativos → InfiniteDrive → Desinstalar**. Seu login e suas pastas
  continuam guardados.
- Seus dados de login e pastas ficam em `%APPDATA%\InfiniteDrive`. **Não compartilhe essa pasta.**
- Prefere sem instalar? Na mesma página tem o **`InfiniteDrive.exe`** portátil: ele abre no navegador e precisa
  ficar com a janela preta aberta.

## 💽 Unidade Infinite no Explorador de Arquivos

O InfiniteDrive também aparece como um disco no **Explorador de Arquivos**: a unidade **Infinite (I:)**,
com **1 PB** de tamanho. Dá para abrir, salvar, copiar, arrastar, renomear e apagar arquivos nela como num
HD comum, e por trás tudo vai para o Telegram.

1. Clique com o botão direito no ícone ☁️ perto do relógio.
2. Marque **Unidade Infinite (I:) no Explorador · 1 PB**.
3. Na primeira vez, o InfiniteDrive pede para instalar o **WinFsp** (gratuito, [winfsp.dev](https://winfsp.dev)).
   Ele baixa o instalador oficial, confere a assinatura digital e abre. O Windows pede permissão de
   administrador uma vez.

Bom saber:

- O **1 PB é simbólico**: o Telegram não limita o total guardado. O que limita na prática é a velocidade da
  sua internet para enviar e baixar.
- Ao salvar na unidade, o arquivo fica primeiro no HD (até 10 GB de cache) e vai para o Telegram por trás.
  Se você fechar o InfiniteDrive antes de terminar, o envio continua quando ele abrir de novo.
- Abrir um arquivo grande pela unidade depende da internet, porque ele vem do Telegram.
- Excluir pela unidade manda para a **Lixeira** do InfiniteDrive (30 dias para restaurar). Salvar por cima
  de um arquivo também guarda a versão antiga na Lixeira.
- Se a letra I: já estiver em uso, a unidade usa outra letra livre.
- A unidade só funciona no aplicativo (instalador), não no `InfiniteDrive.exe` portátil.

## Formatou o PC? 🛡️

Nada se perde. Os arquivos estão no Telegram, e a cada mudança o InfiniteDrive guarda uma cópia das suas
pastas nas Mensagens Salvas (`infinitedrive-backup.json` — não apague essa mensagem). Baixe o `.exe` de novo
e faça login com o mesmo número: tudo volta sozinho. Se o backup tiver sido apagado, use o botão
**🔄 Recuperar arquivos do Telegram**: ele remonta as pastas lendo a legenda de cada arquivo.

## 💻 Backup do PC

No menu **Backup do PC**, marque as pastas que quer guardar (Área de Trabalho, Documentos, Imagens, Músicas,
Vídeos, Downloads) e ligue o backup automático. O InfiniteDrive confere as pastas de tempos em tempos
(15 min, 1 hora, 6 horas ou 1 dia) e envia **só o que é novo ou foi alterado** para a pasta `Backup do PC`.

- Funciona enquanto o InfiniteDrive estiver aberto. Ao abrir de novo, ele põe tudo em dia.
- Apagou um arquivo do PC? A cópia continua na nuvem.
- Alterou um arquivo? A versão nova vai para a nuvem, e a antiga fica 30 dias na Lixeira.
- O primeiro envio pode demorar bastante: a tela mostra quanto falta de cada pasta antes de você ligar.
- Arquivos temporários e atalhos são pulados. Arquivos acima de 2 GB são enviados em partes.

## 🗑️ Lixeira

Excluir um arquivo ou pasta manda para a **Lixeira**: ele continua no Telegram e você pode **restaurar**
quando quiser (logo depois de excluir também aparece um botão **Desfazer**). Depois de 30 dias, ou quando você
clicar em **Excluir para sempre** / **Esvaziar lixeira**, ele é apagado do Telegram de verdade.

## Atalhos

| Tecla | Ação |
|---|---|
| `Ctrl + clique` / `Shift + clique` | Selecionar vários |
| `Ctrl + A` | Selecionar tudo |
| `Delete` | Excluir selecionados |
| `F2` | Renomear |
| `/` | Buscar |
| `← →` na prévia | Arquivo anterior / próximo |

## Como funciona

```
Navegador ──► InfiniteDrive (seu PC) ──► Telegram (Mensagens Salvas)
              └─ db.json: pastas e quais mensagens guardam cada arquivo
```

- Cada arquivo vira uma mensagem nas suas **Mensagens Salvas**, com uma legenda mostrando a pasta e o nome.
- O download é feito em pedaços direto do Telegram, então dá para assistir vídeos sem baixar tudo.
- Excluir um arquivo no InfiniteDrive também apaga a mensagem no Telegram.
- Enviar uma quantidade enorme de arquivos sem parar pode fazer o Telegram pedir uma pausa
  (*FLOOD_WAIT*). O InfiniteDrive espera e continua.

---

## Para desenvolvedores

Rodar pelo código-fonte (precisa do [Node.js](https://nodejs.org) LTS):

```powershell
npm install
npm start
```

Ou dê dois cliques em `iniciar.bat`. Abre em <http://127.0.0.1:3000> e os dados ficam em `data/`.
Pelo código-fonte, cada pessoa usa as próprias chaves de API, criadas em <https://my.telegram.org/apps>
(plataforma *Desktop*).

Gerar o `.exe`:

```powershell
npm run build
```

O `build.js` empacota tudo com esbuild e gera `dist/InfiniteDrive.exe` (Node *single executable*). Se houver
chaves em `INFINITEDRIVE_API_ID` / `INFINITEDRIVE_API_HASH` ou em `data/config.json`, elas são embutidas no
`.exe` para o login pedir só o telefone. As chaves nunca vão para o código-fonte.

Aplicativo com instalador (Electron):

```powershell
npm run app         # abre o aplicativo pelo código-fonte
npm run build:app   # gera dist/InfiniteDrive-Setup-<versão>.exe
```

> O gerador do instalador (NSIS) não funciona em caminhos com mais de ~260 caracteres. Se der
> "could not open file", copie o projeto para uma pasta com caminho curto (ex.: `C:\dev\InfiniteDrive`).

| Arquivo | O que faz |
|---|---|
| `server.js` | Servidor: login no Telegram, pastas, upload, download, backup |
| `webdav.js` | WebDAV em `/dav`, usado pela unidade Infinite do Explorador |
| `electron/drive.js` | Monta a unidade Infinite (rclone + WinFsp) e instala o WinFsp quando falta |
| `scripts/baixar-rclone.js` | Baixa o rclone (SHA-256 conferido) para ir junto no instalador |
| `test/` | Teste do WebDAV e da unidade sem Telegram (`node test/dav-mock.js`) |
| `public/` | Página (HTML, JavaScript e CSS) |
| `electron/main.js`, `build-app.js`, `assets/` | Aplicativo (janela, ícone perto do relógio) e instalador |
| `build.js`, `sea-config.json` | Geração do `.exe` portátil |
| `iniciar.bat` | Atalho para rodar pelo código-fonte no Windows |

Feito com [GramJS](https://github.com/gram-js/gramjs) e [Express](https://expressjs.com). Licença MIT.
