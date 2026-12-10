# Plano: renomear IdleX → IdleStack (retomar na próxima sessão)

Motivo: "IdleX" conflita no nicho com idleDEX (jogo idle) e se perde na busca; IdleHub/IdleDeck/Multi Idle já existem.
Decidido pelo usuário: **IdleStack** (busca rápida não achou uso do nome).

## Antes
- Conferir disponibilidade: Google "IdleStack" (sem associação a jogos), github.com/idlestack, idlestack.com.br (registro.br), INPI.

## Troca de nome (mesmo roteiro da troca MultiDeck → IdleX)
- productName "IdleStack", name "idlestack", AppUserModelId/appId "IdleStack", UA do login Google `IdleStack/1.0`,
  pasta de dados `%APPDATA%\IdleStack` com migração de `IdleX` (migrate.js: adicionar à lista; só pasta com config.json do app),
  login item antigo "IdleX" removido só se apontar para o exe deste app, instalador `IdleStack-Setup.exe`.
- UI, bandeja, notificações, ntfy (título), README, SECURITY.md, docs, site, LICENSE ("IdleStack contributors").
- Repositório: renomear viniciusprado10/idlestack → idlestack (o GitHub redireciona o antigo); atualizar REPO_URL em
  src/main/links.js, app-update.js/app-download.js (URLs de release), workflows, site e o link de feedback.
  ATENÇÃO: o atualizador da 1.0.3 aponta para .../idlex/releases — o redirecionamento do GitHub precisa cobrir a API
  e o download (testar); senão publicar a última versão também no nome antigo.

## Arte nova (original)
- O ícone atual (janelas empilhadas + X) já sugere "stack": trocar o X por um "zZ" (idle) ou por um "S", e deixar a
  pilha mais evidente (3–4 cartas/janelas em cascata). Gerar em src/main/icon.js (npm run icons) → .ico, PNGs, SVG do site.

## Fechamento
- Testes (vitest, check-security, e2e completo), release 1.1.0 pelo build público, conferir atualização 1.0.3 → 1.1.0.

## Estado (rodada 10, 2026-12-10) — feito localmente, commit local, sem push
- Feito: troca de nome, migração (IdleX → IdleStack), login item, UA, ícone "zZ", versão 1.1.0, `nsis.guid` do
  IdleX (instala por cima), release.yml publica também `IdleX-Setup.exe` + `.sha256` (atualizador da 1.0.x).
- `REPO_URL` continua `viniciusprado10/idlestack`, só em `app/src/main/links.js` (app-update/app-download derivam dele).

## Falta
1. Renomear o repositório no GitHub (idlex → idlestack); depois trocar a linha de `REPO_URL` em `links.js` e os
   links fixos de README, SECURITY.md, site (`github.io/idlestack`, issues, releases) e o comentário do release.yml.
2. Testar com a 1.0.3 instalada: `api.github.com/repos/viniciusprado10/idlestack/releases/latest` e
   `.../releases/tags/v1.1.0` redirecionam (301) para o repo novo? O atualizador segue o redirecionamento da API?
   E `github.com/.../idlex/releases/download/v1.1.0/IdleX-Setup.exe` → asset? Se algo falhar: publicar a 1.1.0
   também no repositório antigo (ou manter um repo `idlex` só com releases).
3. GitHub Pages: o site em `viniciusprado10.github.io/idlestack` muda de endereço com o repo (Pages não redireciona).
4. Release 1.1.0 (tag v1.1.0) pelo build público; conferir a instalação por cima da 1.0.3 (mesma pasta, contas
   migradas, item "IdleX" do início com o Windows trocado por "IdleStack") e a atualização 1.0.3 → 1.1.0.
5. Disponibilidade do nome (Google, github.com/idlestack, idlestack.com.br, INPI) — ainda não conferida.
6. e2e completo antes da release (nesta rodada rodaram só os de nome/migração/ícone).

## Feito (2026-12-10)
- Repositório renomeado para viniciusprado10/idlestack; release v1.1.0 pelo build público.
- Ponte: novo repo viniciusprado10/idlex com a release v1.1.0 (cópia de IdleX-Setup.exe + .sha256, digest conferido) para a 1.0.x achar a atualização (ela não segue redirecionamento), e página que redireciona github.io/idlex → github.io/idlestack.
- Próximas versões: só no idlestack (a 1.1.0 já aponta para lá).
