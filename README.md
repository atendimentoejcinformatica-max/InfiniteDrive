# ☁️ InfiniteDrive — sua nuvem ilimitada no Telegram

O InfiniteDrive é uma nuvem pessoal que roda no seu PC e guarda os arquivos na sua própria conta do Telegram
(nas **Mensagens Salvas**). Você organiza tudo em pastas pelo navegador, com prévia de fotos, vídeos,
músicas e PDFs.

- Espaço praticamente ilimitado (o Telegram não cobra pelo armazenamento)
- Arquivos de até **2 GB** cada (**4 GB** com Telegram Premium)
- Miniaturas de fotos e vídeos, modo grade ou lista, tema claro e escuro
- Pastas, favoritos, busca, categorias (Fotos, Vídeos, Músicas, Documentos) e Recentes
- Envie arquivos ou pastas inteiras arrastando para a janela, com velocidade e tempo restante
- Selecione vários itens para mover, baixar, favoritar ou excluir de uma vez
- Menu do botão direito e arrastar itens para dentro de pastas
- Vídeos com avanço e retrocesso (streaming direto do Telegram) e prévia com setas ← →
- Roda só no seu computador: ninguém de fora acessa

### Atalhos

| Tecla | Ação |
|---|---|
| `Ctrl + clique` / `Shift + clique` | Selecionar vários |
| `Ctrl + A` | Selecionar tudo |
| `Delete` | Excluir selecionados |
| `F2` | Renomear |
| `/` | Buscar |
| `← →` na prévia | Arquivo anterior / próximo |

## Passo a passo

### 1. Instalar o Node.js
Baixe a versão **LTS** em <https://nodejs.org> e instale (pode deixar tudo no padrão).

### 2. Pegar o API ID e o API Hash do Telegram
1. Entre em <https://my.telegram.org> com o seu número.
2. Clique em **API development tools**.
3. Preencha *App title* (ex.: `InfiniteDrive`) e *Short name* (ex.: `infinitedrive`) e clique em **Create application**.
4. Copie o **App api_id** e o **App api_hash**.

> ⚠️ Não mostre o API Hash, os códigos de login nem a pasta `data/` em vídeo. Quem tiver o arquivo
> `data/config.json` consegue entrar na sua conta do Telegram. Desfoque essas partes ao gravar.

### 3. Rodar
Dê dois cliques em **`iniciar.bat`**. Na primeira vez ele instala as dependências (leva cerca de um minuto)
e depois abre o navegador em <http://127.0.0.1:3000>.

Ou pelo terminal, dentro da pasta do projeto:

```powershell
npm install
npm start
```

### 4. Fazer login
Cole o API ID, o API Hash e o seu telefone com DDI (ex.: `+5511999999999`). O Telegram manda um código
no próprio app. Se você usa verificação em duas etapas, ele pede a senha também.

Pronto! Arraste arquivos para a janela e eles vão para a sua nuvem.

## Como funciona

```
Navegador ──► Servidor InfiniteDrive (seu PC) ──► Telegram (Mensagens Salvas)
             └─ data/db.json: pastas e quais mensagens guardam cada arquivo
```

- Cada arquivo vira uma mensagem nas suas **Mensagens Salvas**, com uma legenda mostrando a pasta e o nome
  (a legenda é atualizada quando você renomeia ou move).
- A estrutura de pastas fica em `data/db.json` e, **automaticamente**, também no Telegram: a cada mudança o
  InfiniteDrive guarda uma cópia (`infinitedrive-backup.json`) nas Mensagens Salvas. Não apague essa mensagem.

## Formatou o PC? 🛡️

Nada se perde. Instale o InfiniteDrive de novo e faça login com o mesmo número: ele encontra o backup no
Telegram e traz de volta todas as pastas, nomes e favoritos sozinho. Se o backup tiver sido apagado, use
o botão **🔄 Recuperar arquivos do Telegram** (no quadro de armazenamento): ele remonta as pastas lendo a
legenda de cada arquivo.
- O download é feito em pedaços direto do Telegram, então dá para assistir vídeos sem baixar tudo.

## Estrutura do projeto

| Arquivo | O que faz |
|---|---|
| `server.js` | Servidor: login no Telegram, pastas, upload e download |
| `public/index.html` | Página (login e gerenciador de arquivos) |
| `public/app.js` | Lógica da página |
| `public/style.css` | Visual |
| `iniciar.bat` | Atalho para instalar e abrir no Windows |
| `data/` | Criada sozinha: sessão do login, banco de pastas e miniaturas (**não compartilhe**) |

## Dicas e limites

- Para mudar a porta: `set PORT=4000` antes de `npm start`.
- Excluir um arquivo no InfiniteDrive também apaga a mensagem no Telegram.
- Use com moderação: enviar uma quantidade enorme de arquivos sem parar pode fazer o Telegram pedir
  uma pausa (erro *FLOOD_WAIT*). O InfiniteDrive avisa e é só esperar.

Feito com [GramJS](https://github.com/gram-js/gramjs) e [Express](https://expressjs.com). Licença MIT.
