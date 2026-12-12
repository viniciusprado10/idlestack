// Verificações estáticas de segurança (S3, S5, S11, S12, S18, S22). Falha com código 1 se algo aparecer.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { buildFlagsSource } from '../src/main/build.js';
import { checkPackageFuses } from './fuses.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');

// Regras com `code: true` ignoram linhas que são só comentário (comentário não faz mal) — mas as EXCEÇÕES
// (`except`) são sempre linhas de código exatas, ancoradas do início ao fim: um comentário nunca as satisfaz
// (B5 da rodada 5).

const RULES = [
  { id: 'S3', re: /MachineGuid|HardwareConfig|wmic|getmac|machineId|node-machine-id/i, msg: 'identificador de máquina' },
  // única exceção: troca do UA restrita por filtro às páginas de login do Google (mesma linha)
  { id: 'S5', re: /^(?!.*GOOGLE_LOGIN_URLS).*(onBeforeSendHeaders|setUserAgent)/, msg: 'alteração de cabeçalho/UA' },
  // o UA só pode ser tocado para LIMPAR: a mesma linha precisa passar por cleanUserAgent
  { id: 'S5', re: /^(?!.*cleanUserAgent).*userAgentFallback/, msg: 'UA alterado sem cleanUserAgent' },
  // S18 em tempo de execução: o main precisa recusar depuração no app empacotado
  { id: 'S18', re: /ELECTRON_RUN_AS_NODE\s*=|NODE_OPTIONS\s*=/, msg: 'variável de depuração definida pelo app' },
  { id: 'S11', re: /cookies\.get|document\.cookie|localStorage|indexedDB/, msg: 'leitura de dados da conta', allow: ['renderer/'] },
  // extensions/manager.js: só a janela da página de extensão, com webPrefsForExtensionPage (S12/S27)
  // main/lives.js (1.2.0): só as views das lives, com webPrefsForAccount (ver o bloco no fim)
  { id: 'S12', re: /new (BrowserWindow|WebContentsView|BaseWindow)\(/, msg: 'janela/view criada fora dos módulos permitidos', allow: ['main/main.js', 'main/accounts.js', 'main/extensions/manager.js', 'main/lives.js'] },
  // S26: a única rede própria é o download da loja, e só pela sessão em memória de download.js
  { id: 'S26', re: /\.fetch\(/, msg: 'fetch fora do módulo de download de extensões', allow: ['main/extensions/download.js'] },
  { id: 'S26', re: /clients2\.google\.com/, msg: 'destino da loja citado fora de download.js', allow: ['main/extensions/download.js', 'renderer/index.html' /* só o texto que avisa o usuário */] },
  // S34 (rodada 8): a única outra rede própria é o aviso de versão nova — destino só em app-update.js e o
  // fetcher de sessão em memória só no gerenciador de extensões e numa linha exata do main.js
  { id: 'S34', re: /api\.github\.com/, msg: 'destino da verificação de versão fora de app-update.js', allow: ['main/app-update.js', 'renderer/index.html' /* só o texto que avisa o usuário */] },
  {
    id: 'S34',
    re: /sessionFetcher\(/,
    code: true,
    msg: 'rede própria (sessionFetcher) fora dos módulos permitidos',
    allow: ['main/extensions/'],
    except: { 'main/main.js': /^ {4}fetchImpl: sessionFetcher\(net, session\.fromPartition\(UPDATE_PARTITION\)\),$/ },
  },
  // S34 (rodada 9): "Atualizar agora" — hosts de assets e execução de processo só em app-download.js; a única
  // chamada do executor fica no main.js, depois do retorno do executor falso de DEV
  { id: 'S34', re: /githubusercontent/, msg: 'host de assets do GitHub fora de app-download.js', allow: ['main/app-download.js'] },
  {
    id: 'S34',
    re: /\bchild_process\b|\bspawnSync\(|\bspawn\(|\bexecFile(Sync)?\(|\bexecSync\(|\bfork\(|shell\.openPath\(|spawnInstaller\(/,
    code: true,
    msg: 'execução de processo fora de app-download.js',
    allow: ['main/app-download.js'],
    except: { 'main/main.js': /^ {6}app\.once\('quit', \(\) => spawnInstaller\(file\)\); \/\/ depois de as contas fecharem e o config gravar$/ },
  },
  // S36 (rodada 9): avisos no celular — destino padrão citado só em notify-ntfy.js e nos textos da UI; o POST só
  // pela sessão em memória numa linha exata do main.js
  { id: 'S36', re: /ntfy\.sh/, msg: 'servidor ntfy citado fora de notify-ntfy.js', allow: ['main/notify-ntfy.js', 'renderer/'] },
  {
    id: 'S36',
    re: /ntfyPoster\(/,
    code: true,
    msg: 'rede do ntfy fora da linha permitida',
    except: { 'main/main.js': /^ {4}post: ntfyPoster\(net, session\.fromPartition\(NTFY_PARTITION\)\),$/ },
  },
  // servidores falsos dos e2e (rodada 9): variáveis lidas só nas duas linhas guardadas por DEV do main.js
  {
    id: 'S18',
    re: /IDLEX_E2E_(UPDATE|NTFY|KICK|LIVES)_SERVER/,
    code: true,
    msg: 'servidor de teste fora da guarda DEV',
    except: { 'main/main.js': /^const (UPDATE|NTFY|KICK|LIVES)_TEST_SERVER = DEV \? \(process\.env\.IDLEX_E2E_(UPDATE|NTFY|KICK|LIVES)_SERVER \?\? null\) : null;$/ },
  },
  // lives (S37): script na página só em main/live.js, e só a sonda fixa LIVE_PROBE no mundo isolado
  {
    id: 'S37',
    re: /executeJavaScript/,
    code: true,
    msg: 'script em página de conta fora da sonda das lives',
    except: { 'main/live.js': /^ {4}sample = await wc\.executeJavaScriptInIsolatedWorld\(LIVE_WORLD_ID, \[\{ code: LIVE_PROBE \}\]\);$/ },
  },
  // S27: extensão sempre sem acesso a file:// e nunca na sessão padrão
  { id: 'S27', re: /allowFileAccess:\s*true|defaultSession\.extensions/, msg: 'extensão com acesso a arquivos ou na sessão padrão' },
  // B5 (auditoria rodada 4): outras formas de rede própria e a sessão padrão disfarçada
  { id: 'S26', re: /\bhttps?\.get\(|\bhttps?\.request\(|http2\.connect|\btls\.connect\(|\bnet\.connect\(|\bnet\.createConnection\(|\bdgram\b|XMLHttpRequest|new EventSource\(|sendBeacon\(/, msg: 'rede própria fora de download.js', allow: ['main/extensions/download.js'] },
  { id: 'S27', re: /fromPartition\(\s*(['"`])\1\s*\)|defaultSession\.(loadExtension|extensions)|fromPartition\(\s*\)/, msg: 'sessão padrão (fromPartition vazio) com extensões' },
  // CDP (B4 da rodada 3): depurador só no otimizador, com a allowlist fechada de métodos
  { id: 'S18', re: /\.debugger\.(attach|sendCommand)\(/, msg: 'CDP fora de optimizer.js', allow: ['main/optimizer.js'] },
  // S11 (B4 da rodada 3): qualquer menção ao depurador (wc.debugger, wc['debugger'], { debugger: d }, Reflect.get)
  // ou a sendCommand fica só no otimizador. Única exceção: o NOME da permissão 'debugger' na lista de perigos
  // das extensões (linha só com o texto, em manifest.js).
  { id: 'S11', re: /\bdebugger\b|\bsendCommand\b/, msg: 'depurador (CDP) fora de optimizer.js', allow: ['main/optimizer.js'], except: { 'main/extensions/manifest.js': /^\s*'debugger',\s*$/ } },
  // S11: métodos CDP que LEEM a página/conta não aparecem em lugar nenhum (nem no otimizador)
  // única exceção (1.3.0, Modo jogo): a constante do método de ciclo de vida em optimizer.js (só congela/retoma, com
  // os dois estados fixos de LIFECYCLE_ALLOWLIST; não lê nada da página)
  {
    id: 'S11',
    re: /['"`](Runtime|Network|Storage|DOMStorage|IndexedDB|Page|Target)\.[A-Za-z]/,
    msg: 'método CDP de leitura',
    except: { 'main/optimizer.js': /^const LIFECYCLE_METHOD = 'Page\.setWebLifecycleState';$/ },
  },
  // S38 (1.3.0): prioridade de processo só no Modo jogo (gamemode.js), numa linha exata (os pids vêm das contas/lives)
  {
    id: 'S38',
    re: /setPriority\b/,
    code: true,
    msg: 'prioridade de processo fora do Modo jogo',
    except: { 'main/gamemode.js': /^ {4}priority = \{ get: \(pid\) => os\.getPriority\(pid\), set: \(pid, p\) => os\.setPriority\(pid, p\) \},$/ },
  },
  // modo de teste e2e "quieto" (quiet.js): a variável só é lida na expressão de quietModeEnabled (junto de
  // dev === true), e só o main.js liga o modo, dentro de if (QUIET_E2E) (ver também os blocos no fim)
  {
    id: 'S18',
    re: /MULTIDECK_E2E_HIDDEN/,
    code: true,
    msg: 'modo de teste e2e fora de quietModeEnabled',
    except: { 'main/quiet.js': /^ {2}return dev === true && env\?\.MULTIDECK_E2E_HIDDEN === '1';$/ },
  },
  {
    id: 'S18',
    re: /enableQuietWindows\(/,
    code: true,
    msg: 'modo de teste e2e ligado fora do main.js',
    except: {
      'main/quiet.js': /^export function enableQuietWindows\(pos\) \{$/,
      'main/main.js': /^ {4}enableQuietWindows\(\{ x: p\.x \+ 4_000, y: p\.y \}\);$/,
    },
  },
  // M3 (rodada 5): "é desenvolvimento?" só por isDevBuild (build.js). app.isPackaged e process.defaultApp
  // sozinhos não guardam nada: aparecem só na linha do DEV do main.js e na função de build.js.
  {
    id: 'S18',
    re: /isPackaged|defaultApp/,
    code: true,
    msg: 'isPackaged/defaultApp fora de isDevBuild (use DEV)',
    except: {
      'main/main.js': /^const DEV = isDevBuild\(\{ release: RELEASE, isPackaged: app\.isPackaged, defaultApp: process\.defaultApp \}\);$/,
      'main/build.js': /^export function isDevBuild\(\{ release, isPackaged, defaultApp \}\) \{$|^ {2}return release === false && isPackaged === false && defaultApp === true;$/,
    },
  },
  {
    id: 'S18',
    re: /MEU_DECK_USER_DATA/,
    code: true,
    msg: 'pasta de dados de teste fora da guarda DEV',
    except: { 'main/main.js': /^if \(DEV && process\.env\.MEU_DECK_USER_DATA\) \{$|^ {2}app\.setPath\('userData', process\.env\.MEU_DECK_USER_DATA\);$/ },
  },
  { id: 'S27', re: /loadExtension\(/, msg: 'loadExtension fora do gerenciador de extensões', allow: ['main/extensions/manager.js'] },
  { id: 'S12', re: /nodeIntegration:\s*true|contextIsolation:\s*false|sandbox:\s*false|webSecurity:\s*false/, msg: 'webPreferences fraco' },
  { id: 'S18', re: /^(?!.*DEBUG_SWITCHES).*(remote-debugging-port['"]\s*,|appendSwitch\(\s*['"](remote-debugging|inspect)|inspect-brk)/, msg: 'porta de depuração (a lista DEBUG_SWITCHES do main é a que BLOQUEIA)' },
  { id: 'S22', re: /\beval\(|new Function\(|innerHTML\s*=|insertAdjacentHTML/, msg: 'execução/injeção de HTML ou código' },
  // única exceção: download da Chrome Web Store por ação do usuário (S26), com destinos fixos e testados
  // rodada 9: e o POST dos avisos no celular (S36), só em notify-ntfy.js (ver o bloco no fim)
  { id: 'S1', re: /\bfetch\(|net\.request|https?\.request\(|new WebSocket\(/, msg: 'rede própria do app', allow: ['main/extensions/download.js', 'main/notify-ntfy.js'] },
];

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? walk(p) : /\.(c?js|mjs|html)$/.test(d.name) ? [p] : [];
  });
}

/** Linha que é só comentário (//, /*, * de bloco). */
function isCommentLine(line) {
  return /^\s*(\/\/|\/\*|\*)/.test(line);
}

/** Texto sem as linhas de comentário e sem comentários no fim da linha (` // ...`), para as checagens de bloco. */
export function codeText(text) {
  return text
    .split('\n')
    .filter((l) => !isCommentLine(l))
    .map((l) => l.replace(/\s+\/\/\s.*$/, ''))
    .join('\n');
}

/** Lê os fontes de src/ como [{ rel, text }]. */
export function loadSources(dir = root) {
  return walk(dir).map((file) => ({ rel: path.relative(dir, file).replaceAll('\\', '/'), text: fs.readFileSync(file, 'utf8') }));
}

/** Todas as verificações; devolve a lista de problemas (vazia = ok). */
export function checkSources(files) {
  const problems = [];
  const byRel = new Map(files.map((f) => [f.rel, f.text]));
  for (const { rel, text } of files) {
    text.split('\n').forEach((raw, i) => {
      const line = raw.replace(/\r$/, '');
      for (const r of RULES) {
        if (r.allow?.some((a) => rel.startsWith(a))) continue;
        if (r.code && isCommentLine(line)) continue;
        if (r.except?.[rel]?.test(line)) continue;
        if (r.re.test(line)) problems.push(`${r.id} ${rel}:${i + 1} ${r.msg}: ${line.trim()}`);
      }
    });
  }

  // B5: em extensions/manager.js toda janela nova precisa usar webPrefsForExtensionPage
  {
    const rel = 'main/extensions/manager.js';
    const text = codeText(byRel.get(rel) ?? '');
    const windows = (text.match(/new BrowserWindow\(/g) ?? []).length;
    const prefs = (text.match(/webPreferences:\s*webPrefsForExtensionPage\(/g) ?? []).length;
    if (windows !== prefs) problems.push(`S12 ${rel}: ${windows} new BrowserWindow e ${prefs} webPrefsForExtensionPage`);
  }

  // 1.2.0: em lives.js só WebContentsView (nada de janela), cada uma com webPrefsForAccount, sem preload próprio,
  // e a sonda só pela função probeLive de live.js
  {
    const rel = 'main/lives.js';
    const text = codeText(byRel.get(rel) ?? '');
    const views = (text.match(/new WebContentsView\(/g) ?? []).length;
    const prefs = (text.match(/new WebContentsView\(\{ webPreferences: webPrefsForAccount\(accountId\) \}\)/g) ?? []).length;
    if (views !== prefs || /new (BrowserWindow|BaseWindow)\(|preload/.test(text)) problems.push(`S12 ${rel}: só WebContentsView com webPrefsForAccount(accountId), sem janela nem preload`);
  }
  // 1.2.0: a janela Lives usa a fábrica da UI com o preload mínimo dela; o login da plataforma, a da conta
  {
    const rel = 'main/main.js';
    const text = codeText(byRel.get(rel) ?? '');
    if (!/webPreferences: webPrefsForUi\(path\.join\(here, '\.\.\/preload\/lives\.cjs'\)\),/.test(text)) problems.push(`S12 ${rel}: janela Lives precisa de webPrefsForUi(preload/lives.cjs)`);
    const prefs = text.match(/webPreferences: [^\n]*/g) ?? [];
    for (const p of prefs) {
      if (!/^webPreferences: (webPrefsForUi\(path\.join\(here, '\.\.\/preload\/(ui|lives)\.cjs'\)\)|webPrefsForAccount\(accountId\)),$/.test(p)) problems.push(`S12 ${rel}: webPreferences fora da fábrica: ${p}`);
    }
  }

  // Modo de teste e2e e M3 (rodada 5), sempre sobre o código sem comentários:
  // - DEV vem de isDevBuild com RELEASE, isPackaged e defaultApp reais; QUIET_E2E vem de quietModeEnabled com DEV;
  // - a única chamada de enableQuietWindows fica dentro de `if (QUIET_E2E) {`;
  // - a recusa de depuração (S18) vale sempre que não for DEV;
  // - build-flags.js é exatamente o que o empacotamento gera (RELEASE true ou false, nada calculado).
  {
    const rel = 'main/main.js';
    const text = codeText(byRel.get(rel) ?? '');
    const calls = text.match(/enableQuietWindows\(/g) ?? [];
    const guarded = text.match(/if \(QUIET_E2E\) \{[^}]*enableQuietWindows\(/g) ?? [];
    if (calls.length !== 1 || guarded.length !== 1) problems.push(`S18 ${rel}: enableQuietWindows precisa aparecer uma vez, dentro de if (QUIET_E2E)`);
    if (!/^const DEV = isDevBuild\(\{ release: RELEASE, isPackaged: app\.isPackaged, defaultApp: process\.defaultApp \}\);$/m.test(text)) {
      problems.push(`S18 ${rel}: DEV precisa vir de isDevBuild({ release: RELEASE, isPackaged: app.isPackaged, defaultApp: process.defaultApp })`);
    }
    if (!/^import \{ RELEASE \} from '\.\/build-flags\.js';$/m.test(text)) problems.push(`S18 ${rel}: RELEASE precisa vir de ./build-flags.js`);
    if (!/^const QUIET_E2E = quietModeEnabled\(\{ dev: DEV, env: process\.env \}\);$/m.test(text)) {
      problems.push(`S18 ${rel}: QUIET_E2E precisa vir de quietModeEnabled({ dev: DEV, env: process.env })`);
    }
    const userData = text.match(/MEU_DECK_USER_DATA/g) ?? [];
    if (userData.length !== 2 || !/^if \(DEV && process\.env\.MEU_DECK_USER_DATA\) \{\n {2}app\.setPath\('userData', process\.env\.MEU_DECK_USER_DATA\);\n\}$/m.test(text)) {
      problems.push(`S18 ${rel}: MEU_DECK_USER_DATA só no bloco if (DEV && …) { app.setPath(…) }`);
    }
    if (!/^if \(\n {2}!DEV &&\n {2}\(DEBUG_SWITCHES\.some/m.test(text)) problems.push(`S18 ${rel}: a recusa de depuração precisa valer com !DEV`);
    // S34: a sessão da verificação de versão é em memória (nunca persist:) e só ela recebe o sessionFetcher
    if (!/^const UPDATE_PARTITION = 'idlex-update';$/m.test(text)) problems.push(`S34 ${rel}: UPDATE_PARTITION precisa ser 'idlex-update' (sessão em memória)`);
    // S36: sessão própria em memória para o ntfy
    if (!/^const NTFY_PARTITION = 'idlex-ntfy';$/m.test(text)) problems.push(`S36 ${rel}: NTFY_PARTITION precisa ser 'idlex-ntfy' (sessão em memória)`);
    // S34 (rodada 9): o instalador só roda fora de DEV, depois que o app sai
    if (!/ {6}if \(DEV\) \{\n {8}updateTestLog\.push\([^\n]*\n {8}return;\n {6}\}\n {6}app\.once\('quit', \(\) => spawnInstaller\(file\)\);/.test(text)) {
      problems.push(`S34 ${rel}: spawnInstaller só depois do retorno do executor falso de DEV`);
    }
    if (/\b(DEV|QUIET_E2E|RELEASE)\s*=[^=]/.test(text.replace(/^const (DEV|QUIET_E2E) = .*$/gm, ''))) {
      problems.push(`S18 ${rel}: DEV/QUIET_E2E/RELEASE redefinidos`);
    }
  }
  // S36: um único net.request em notify-ntfy.js, POST sem cookies e sem seguir redirecionamento
  {
    const rel = 'main/notify-ntfy.js';
    const text = codeText(byRel.get(rel) ?? '');
    const reqs = text.match(/net\.request\(/g) ?? [];
    const ok = /net\.request\(\{ url, method: 'POST', session: ses, credentials: 'omit', useSessionCookies: false, redirect: 'error', cache: 'no-store' \}\)/.test(text);
    if (reqs.length !== 1 || !ok) problems.push(`S36 ${rel}: um único net.request POST com credentials 'omit', useSessionCookies false e redirect 'error'`);
  }
  // S34 (rodada 9): o download não segue redirecionamento sozinho (cada destino passa por isAllowedAssetUrl)
  {
    const rel = 'main/app-download.js';
    const text = codeText(byRel.get(rel) ?? '');
    const calls = text.match(/fetchImpl\(/g) ?? [];
    const manual = text.match(/fetchImpl\(current, \{ method: 'GET', credentials: 'omit', redirect: 'manual', cache: 'no-store', signal \}\)/g) ?? [];
    if (calls.length !== 1 || manual.length !== 1) problems.push(`S34 ${rel}: um único fetchImpl, GET sem cookies e redirect 'manual'`);
    if (!/isAllowedAssetUrl\(current, src\)/.test(text)) problems.push(`S34 ${rel}: todo destino passa por isAllowedAssetUrl`);
  }
  {
    const rel = 'main/build-flags.js';
    const text = byRel.get(rel);
    if (text !== buildFlagsSource(false) && text !== buildFlagsSource(true)) problems.push(`S18 ${rel}: conteúdo diferente do gerado por scripts/build-flags.js`);
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  // S19: os fuses do package.json (o dist.js confere de novo no executável empacotado)
  const pkg = JSON.parse(fs.readFileSync(path.join(root, '..', 'package.json'), 'utf8'));
  const problems = [...checkSources(loadSources()), ...checkPackageFuses(pkg)];
  if (problems.length) {
    console.error(problems.join('\n'));
    process.exit(1);
  }
  console.log('check-security: ok');
}
