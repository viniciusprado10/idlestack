// Fase 3: extensões Chrome por conta (docs/ARQUITETURA.md, "Extensões"). Electron real + jogo falso em 127.0.0.1.
// A extensão de teste (e2e/fixtures/ext-marca) é nossa: marca a página, tem service worker que usa chrome.windows
// no topo (prova a camada de compatibilidade) e um painel que usa chrome.tabs.query/sendMessage.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import crypto from 'node:crypto';
import { makeCrx } from '../test/helpers/make-crx.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
const FIXTURE = path.join(here, 'fixtures', 'ext-marca');
// Cópias reais da loja (dado não confiável, só instaladas pelo mecanismo do app). Sem elas, o teste é pulado.
// CRX reais (opcional): baixe-os numa pasta e aponte IDLEX_REAL_CRX_DIR para ela; sem eles o teste é pulado.
const REAL_DIR = process.env.IDLEX_REAL_CRX_DIR ?? process.env.MULTIDECK_REAL_CRX_DIR ?? path.join(os.tmpdir(), 'idlex-crx');
const ROTOM = path.join(REAL_DIR, 'olccbpdjdkbfgondiiaicmlifhbcggmk.crx');
const HUNT = path.join(REAL_DIR, 'mhnplloljgchpfpcpbhmcokmnefodjnh.crx');

let server;
let port;
const hits = []; // hosts que chegaram ao servidor em /ping

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url.startsWith('/ping')) {
      hits.push(req.headers.host);
      res.writeHead(200, { 'access-control-allow-origin': '*' });
      res.end('ok');
      return;
    }
    if (req.url === '/favicon.ico') {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>Jogo falso</title><h1>Jogo idle de teste</h1>');
  });
  // WebSocket mínimo (só o aperto de mão): prova se a conexão chegou ao servidor
  server.on('upgrade', (req, socket) => {
    hits.push(`ws:${req.headers.host}`);
    const accept = crypto.createHash('sha1').update(`${req.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols
Upgrade: websocket
Connection: Upgrade
Sec-WebSocket-Accept: ${accept}

`);
    socket.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
});
test.afterAll(() => server?.close());

const gameUrl = (name) => `http://127.0.0.1:${port}/jogo/${name}`;

async function launch(userData = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-e2e-ext-')), args = []) {
  const app = await electron.launch({ args: [...args, '.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  return { app, win, userData };
}

/** O diálogo nativo de arquivo/pasta devolve `file` (no main). */
const pickNext = (app, file) =>
  app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
  }, file);

const state = (win) => win.evaluate(() => window.deck.getState());
const okCount = (win) => win.evaluate(() => window.deck.getState().then((s) => Object.values(s.status).filter((x) => x.status === 'ok').length));

async function installFrom(app, win, source, file, { blockedHosts = [], confirmDanger = false } = {}) {
  await pickNext(app, file);
  const { token, report } = await win.evaluate((s) => window.deck.analyzeExtension(s), source);
  const res = await win.evaluate(([t, c, b]) => window.deck.installExtension(t, c, b), [token, confirmDanger, blockedHosts]);
  return { report, res };
}

/** Executa JS na página do jogo da conta (webContents da partição persist:acct-<id>, o mais novo). */
function inGame(app, id, js) {
  return app.evaluate(
    async ({ webContents, session }, [accId, code]) => {
      const ses = session.fromPartition(`persist:acct-${accId}`);
      const wc = webContents
        .getAllWebContents()
        .filter((w) => !w.isDestroyed() && w.session === ses && w.getURL().startsWith('http'))
        .sort((a, b) => b.id - a.id)[0];
      if (!wc) throw new Error('jogo da conta não encontrado');
      return wc.executeJavaScript(code, true);
    },
    [id, js],
  );
}

const marca = (app, id) => inGame(app, id, 'document.documentElement.getAttribute("data-marca")');

/** Janela de página de extensão aberta (ou null): URL, partição e o `resultado` do painel. */
function extWindow(app, extId) {
  return app.evaluate(async ({ BrowserWindow, session }, [eid]) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith(`chrome-extension://${eid}/`));
    if (!w) return null;
    const wc = w.webContents;
    if (wc.isLoading()) await new Promise((r) => wc.once('did-stop-loading', r));
    return { url: wc.getURL(), sessionId: wc.session.storagePath, parent: Boolean(w.getParentWindow()) };
  }, [extId]);
}

const extResult = (app, extId, js = 'window.resultado') =>
  app.evaluate(async ({ BrowserWindow }, [eid, code]) => {
    const w = BrowserWindow.getAllWindows().find((x) => !x.isDestroyed() && x.webContents.getURL().startsWith(`chrome-extension://${eid}/`));
    return w.webContents.executeJavaScript(code, true);
  }, [extId, js]);

const storagePathOf = (app, id) => app.evaluate(({ session }, accId) => session.fromPartition(`persist:acct-${accId}`).storagePath, id);

test('extensão: desligada não roda; ligada em A roda só em A; painel na partição de A; desligar remove', async () => {
  const { app, win } = await launch();
  const { report, res } = await installFrom(app, win, 'folder', FIXTURE);
  expect(report.name).toBe('Marca de teste do IdleStack');
  expect(report.compat).toBe(true);
  expect(report.page).toBe('painel.html');
  const extId = res.id;

  const a = await win.evaluate((u) => window.deck.addAccount('A', u), gameUrl('A'));
  const b = await win.evaluate((u) => window.deck.addAccount('B', u), gameUrl('B'));
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(2);

  // instalada, mas desligada em todas as contas
  let s = await state(win);
  expect(s.config.extensions).toEqual([expect.objectContaining({ id: extId, enabledAccounts: [] })]);
  expect(await marca(app, a.id)).toBeNull();
  expect(await marca(app, b.id)).toBeNull();

  // liga só em A: a página de A é recarregada e a extensão roda nela; B continua limpa
  const on = await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, true), [extId, a.id]);
  expect(on.reloaded).toEqual([a.id]);
  await expect.poll(() => marca(app, a.id).catch(() => null), { timeout: 15_000 }).toBe('sim');
  expect(await marca(app, b.id)).toBeNull();
  const loaded = await app.evaluate(({ session }, ids) => ids.map((id) => session.fromPartition(`persist:acct-${id}`).extensions.getAllExtensions().map((x) => x.id)), [a.id, b.id]);
  expect(loaded).toEqual([[extId], []]);
  expect(await app.evaluate(({ session }) => session.defaultSession.extensions.getAllExtensions().length)).toBe(0);

  // botão da extensão na célula de A (e só em A)
  await expect.poll(() => win.locator(`.cell[data-id="${a.id}"] .ext-open`).count()).toBe(1);
  expect(await win.locator(`.cell[data-id="${b.id}"] .ext-open`).count()).toBe(0);

  // painel (página da extensão) abre na partição de A, sem preload, e só enxerga a aba de A
  await win.locator(`.cell[data-id="${a.id}"] .ext-open`).click();
  await expect.poll(() => extWindow(app, extId).then((w) => w?.url ?? null), { timeout: 10_000 }).toBe(`chrome-extension://${extId}/painel.html`);
  const w = await extWindow(app, extId);
  expect(w.sessionId).toBe(await storagePathOf(app, a.id));
  expect(w.parent).toBe(true);
  const r = await extResult(app, extId);
  expect(r.abas).toEqual([gameUrl('A')]); // a conta B não aparece
  expect(r.ping).toEqual({ pong: gameUrl('A') }); // chrome.tabs.sendMessage chega ao content script de A
  expect(r.sw).toEqual({ vivo: true, windows: 'object', action: 'object' }); // service worker vivo (compatibilidade)

  // a janela fica presa: não navega para outro site nem abre popups
  const nav = await extResult(app, extId, "location.href = 'https://exemplo.com/'; window.open('https://exemplo.com/'); new Promise((r) => setTimeout(() => r(location.href), 800))");
  expect(nav).toBe(`chrome-extension://${extId}/painel.html`);

  // desligar em A: remove da sessão, fecha o painel e a marca some depois da recarga
  const off = await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, false), [extId, a.id]);
  expect(off.reloaded).toEqual([a.id]);
  await expect.poll(() => marca(app, a.id).catch(() => 'recarregando'), { timeout: 15_000 }).toBeNull();
  expect(await extWindow(app, extId)).toBeNull();
  expect(await app.evaluate(({ session }, id) => session.fromPartition(`persist:acct-${id}`).extensions.getAllExtensions().length, a.id)).toBe(0);
  await app.close();
});

test('extensão: hosts bloqueados valem só nas contas onde ela está ligada', async () => {
  const { app, win } = await launch();
  const { res } = await installFrom(app, win, 'folder', FIXTURE);
  const a = await win.evaluate((u) => window.deck.addAccount('A', u), gameUrl('A'));
  const b = await win.evaluate((u) => window.deck.addAccount('B', u), gameUrl('B'));
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(2);
  await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, true), [res.id, a.id]);
  await expect.poll(() => marca(app, a.id).catch(() => null), { timeout: 15_000 }).toBe('sim');

  // *.localhost resolve para o próprio computador: dá para provar o bloqueio sem rede externa
  const target = `http://bloqueado.localhost:${port}/ping`;
  const tryFetch = (id) => inGame(app, id, `fetch(${JSON.stringify(target)}, { mode: 'no-cors' }).then(() => 'ok', () => 'bloqueado')`);
  hits.length = 0;
  expect(await tryFetch(a.id)).toBe('ok');
  expect(hits.length).toBe(1);

  await win.evaluate((e) => window.deck.updateExtension({ id: e, blockedHosts: ['bloqueado.localhost'] }), res.id);
  expect((await state(win)).config.extensions[0].blockedHosts).toEqual(['bloqueado.localhost']);
  hits.length = 0;
  expect(await tryFetch(a.id)).toBe('bloqueado');
  expect(hits.length).toBe(0);
  expect(await tryFetch(b.id)).toBe('ok'); // B não tem a extensão ligada
  expect(hits.length).toBe(1);

  // B1 (auditoria rodada 4): WebSocket para host bloqueado também falha; na conta B abre
  const tryWs = (id) =>
    inGame(app, id, `new Promise((r) => { const ws = new WebSocket('ws://bloqueado.localhost:${port}/'); ws.onopen = () => { ws.close(); r('aberto'); }; ws.onerror = () => r('bloqueado'); setTimeout(() => r('tempo'), 5000); })`);
  hits.length = 0;
  expect(await tryWs(a.id)).toBe('bloqueado');
  expect(hits).toEqual([]);
  expect(await tryWs(b.id)).toBe('aberto');
  expect(hits).toEqual([`ws:bloqueado.localhost:${port}`]);

  // remover a extensão (confirmada na UI) tira o bloqueio e os arquivos
  await win.evaluate((e) => window.deck.removeExtension(e), res.id);
  expect((await state(win)).config.extensions).toEqual([]);
  hits.length = 0;
  await expect.poll(() => tryFetch(a.id).catch(() => 'recarregando'), { timeout: 15_000 }).toBe('ok');
  await app.close();
});

test('S33: extensão não alcança as páginas de login do Google; a página da conta sim', async () => {
  // accounts.google.com resolve para o próprio PC (porta fechada): nada sai para a rede
  const { app, win, userData } = await launch(undefined, ['--host-resolver-rules=MAP accounts.google.com 127.0.0.1:9']);
  const { res } = await installFrom(app, win, 'folder', FIXTURE);
  const manifest = JSON.parse(fs.readFileSync(path.join(userData, 'extensions', res.id, '1.0.0', 'manifest.json'), 'utf8'));
  expect(manifest.content_scripts[0].exclude_matches).toContain('*://accounts.google.com/*');
  const a = await win.evaluate((u) => window.deck.addAccount('A', u), gameUrl('A'));
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, true), [res.id, a.id]);
  await expect.poll(() => marca(app, a.id).catch(() => null), { timeout: 15_000 }).toBe('sim');
  // erros de rede da sessão de A: ERR_BLOCKED_BY_CLIENT = cancelado pelo IdleStack; outro erro = chegou a tentar
  await app.evaluate(({ session }, id) => {
    globalThis.__erros = [];
    session.fromPartition(`persist:acct-${id}`).webRequest.onErrorOccurred((d) => globalThis.__erros.push(`${new URL(d.url).pathname} ${d.error}`));
  }, a.id);
  const erros = () => app.evaluate(() => globalThis.__erros);
  const tentar = (p) => `fetch('https://accounts.google.com${p}', { mode: 'no-cors' }).then(() => 'ok', () => 'falhou')`;
  await win.locator(`.cell[data-id="${a.id}"] .ext-open`).click();
  await expect.poll(() => extWindow(app, res.id).then((w) => w?.url ?? null), { timeout: 10_000 }).not.toBeNull();
  expect(await extResult(app, res.id, tentar('/da-extensao'))).toBe('falhou');
  expect(await inGame(app, a.id, tentar('/do-jogo'))).toBe('falhou'); // porta fechada, mas não foi o IdleStack
  await expect.poll(erros).toEqual(expect.arrayContaining(['/da-extensao net::ERR_BLOCKED_BY_CLIENT']));
  const doJogo = (await erros()).find((e) => e.startsWith('/do-jogo'));
  expect(doJogo).toBeTruthy();
  expect(doJogo).not.toContain('ERR_BLOCKED_BY_CLIENT');
  await app.close();
});

test('CRX: assinatura verificada, ID derivado da chave, pacote alterado recusado; perigosa exige confirmação dupla', async () => {
  const { app, win, userData } = await launch();
  const files = Object.fromEntries(fs.readdirSync(FIXTURE).map((n) => [n, fs.readFileSync(path.join(FIXTURE, n))]));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-e2e-crx-'));
  const good = makeCrx({ files });
  fs.writeFileSync(path.join(dir, 'ok.crx'), good.crx);
  fs.writeFileSync(path.join(dir, 'alterado.crx'), makeCrx({ files, tamper: true }).crx);
  const perigosa = { ...JSON.parse(files['manifest.json']), host_permissions: ['<all_urls>'], permissions: ['cookies'] };
  fs.writeFileSync(path.join(dir, 'perigosa.crx'), makeCrx({ files: { ...files, 'manifest.json': JSON.stringify(perigosa) } }).crx);

  await pickNext(app, path.join(dir, 'alterado.crx'));
  await expect(win.evaluate(() => window.deck.analyzeExtension('file'))).rejects.toThrow(/não confere/);

  const { report, res } = await installFrom(app, win, 'file', path.join(dir, 'ok.crx'));
  expect(report.source).toBe('crx');
  expect(report.storeSigned).toBe(false);
  const expectedId = [...good.crxId].map((x) => String.fromCharCode(97 + (x >> 4), 97 + (x & 15))).join('');
  expect(res.id).toBe(expectedId);
  const manifest = JSON.parse(fs.readFileSync(path.join(userData, 'extensions', res.id, '1.0.0', 'manifest.json'), 'utf8'));
  expect(manifest.background.service_worker).toBe('multideck_compat_sw.js');

  await pickNext(app, path.join(dir, 'perigosa.crx'));
  const p = await win.evaluate(() => window.deck.analyzeExtension('file'));
  expect(p.report.danger.length).toBe(2);
  // rodada 8: quem decide é a caixa NATIVA do main; o confirmDanger da UI não basta
  await app.evaluate(({ dialog }) => {
    globalThis.__dangerAsked = [];
    dialog.showMessageBox = async (_w, opts) => {
      globalThis.__dangerAsked.push(opts?.message ?? _w?.message);
      return { response: globalThis.__dangerOk ? 1 : 0 };
    };
  });
  await expect(win.evaluate((t) => window.deck.installExtension(t, true, []), p.token)).rejects.toThrow(/não foram confirmados/);
  expect(await app.evaluate(() => globalThis.__dangerAsked.length)).toBe(1);
  await app.evaluate(() => (globalThis.__dangerOk = true));
  // UI: precisa marcar "Entendo os riscos" e clicar duas vezes (e depois a caixa nativa)
  await win.click('#btn-extensions');
  await pickNext(app, path.join(dir, 'perigosa.crx'));
  await win.click('#ext-file');
  await expect(win.locator('#ext-review')).toBeVisible();
  await expect(win.locator('#ext-review-danger')).toBeVisible();
  await win.click('#ext-install');
  await expect(win.locator('#ext-error')).toContainText('Entendo os riscos');
  await win.check('#ext-danger-ok');
  await win.click('#ext-install');
  await expect(win.locator('#ext-install')).toContainText('Confirmar');
  await win.click('#ext-install');
  await expect(win.locator('#ext-notice')).toContainText('Instalada');
  expect(await app.evaluate(() => globalThis.__dangerAsked.length)).toBe(2);
  expect((await state(win)).config.extensions.map((e) => e.enabledAccounts)).toEqual([[], []]);
  await app.close();
});

test('reinício: a extensão ligada em A volta a rodar desde o 1º carregamento, ainda só em A', async () => {
  const first = await launch();
  const { res } = await installFrom(first.app, first.win, 'folder', FIXTURE);
  const a = await first.win.evaluate((u) => window.deck.addAccount('A', u), gameUrl('A'));
  const b = await first.win.evaluate((u) => window.deck.addAccount('B', u), gameUrl('B'));
  await expect.poll(() => okCount(first.win), { timeout: 20_000 }).toBe(2);
  await first.win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, true), [res.id, a.id]);
  await first.app.close();
  const { app, win } = await launch(first.userData);
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(2);
  expect(await marca(app, a.id)).toBe('sim');
  expect(await marca(app, b.id)).toBeNull();
  expect((await state(win)).config.extensions[0].enabledAccounts).toEqual([a.id]);
  await app.close();
});

test('UI: diálogo Extensões lista, liga por conta e remove com confirmação', async () => {
  const { app, win } = await launch();
  const { res } = await installFrom(app, win, 'folder', FIXTURE);
  const a = await win.evaluate((u) => window.deck.addAccount('Conta A', u), gameUrl('A'));
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  await win.click('#btn-extensions');
  const card = win.locator(`.ext-card[data-ext-id="${res.id}"]`);
  await expect(card).toContainText('Marca de teste do IdleStack');
  await expect(card).toContainText('modo de compatibilidade');
  await card.locator(`input[data-account-id="${a.id}"]`).check();
  await expect(win.locator('#ext-notice')).toContainText('recarregada');
  await expect.poll(() => marca(app, a.id).catch(() => null), { timeout: 15_000 }).toBe('sim');
  // views das contas escondidas enquanto o diálogo está aberto
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.filter((v) => v.getVisible()).length)).toBe(0);
  await card.getByRole('button', { name: 'Remover…' }).click();
  await card.getByRole('button', { name: 'Remover de vez' }).click();
  await expect(win.locator('.ext-list .empty')).toBeVisible();
  await app.close();
});

test('cópias reais da loja (Rotom Sniper e /hunt) instaladas pelo arquivo carregam sem erro', async () => {
  test.skip(!fs.existsSync(ROTOM) || !fs.existsSync(HUNT), 'CRX reais ausentes');
  const { app, win } = await launch();
  // sem rede: bloqueia o que estas extensões contatam (e o próprio jogo), só nesta conta de teste
  const rotom = await installFrom(app, win, 'file', ROTOM, { blockedHosts: ['raw.githubusercontent.com', 'pokeidle.io'] });
  expect(rotom.report).toMatchObject({ id: 'olccbpdjdkbfgondiiaicmlifhbcggmk', storeSigned: true, compat: true, page: 'cockpit.html', danger: [] });
  expect(rotom.report.permissions).toEqual(['storage', 'tabs']);
  const hunt = await installFrom(app, win, 'file', HUNT, { blockedHosts: ['api.hunt-medidas.workers.dev', 'pokeidleguide.io', 'pokeidle-gg.pages.dev'] });
  expect(hunt.report).toMatchObject({ id: 'mhnplloljgchpfpcpbhmcokmnefodjnh', storeSigned: true, mainWorld: true, page: null, danger: [] });
  expect(hunt.report.suggestedBlock).toEqual(['api.hunt-medidas.workers.dev']);
  expect(hunt.report.offeredBlock).toEqual(expect.arrayContaining(['pokeidleguide.io', 'pokeidle-gg.pages.dev']));

  const a = await win.evaluate((u) => window.deck.addAccount('A', u), gameUrl('A'));
  const b = await win.evaluate((u) => window.deck.addAccount('B', u), gameUrl('B'));
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(2);
  for (const id of [rotom.res.id, hunt.res.id]) await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, true), [id, a.id]);
  const s = await state(win);
  expect(s.extensions[rotom.res.id].error).toBeNull();
  expect(s.extensions[hunt.res.id].error).toBeNull();
  const loaded = await app.evaluate(({ session }, id) => session.fromPartition(`persist:acct-${id}`).extensions.getAllExtensions().map((x) => x.id).sort(), a.id);
  expect(loaded).toEqual([hunt.res.id, rotom.res.id].sort());

  // "Cockpit": abre cockpit.html na partição de A; o service worker do Rotom responde (compatibilidade)
  await win.evaluate(([e, acc]) => window.deck.openExtension(e, acc), [rotom.res.id, a.id]);
  await expect.poll(() => extWindow(app, rotom.res.id).then((w) => w?.url ?? null), { timeout: 10_000 }).toBe(`chrome-extension://${rotom.res.id}/cockpit.html`);
  expect((await extWindow(app, rotom.res.id)).sessionId).toBe(await storagePathOf(app, a.id));
  const sw = await extResult(app, rotom.res.id, "new Promise((r) => chrome.runtime.sendMessage({ action: 'OPEN_COCKPIT' }, (x) => r(x ?? chrome.runtime.lastError?.message)))");
  expect(sw).toEqual({ ok: true });
  const tabs = await extResult(app, rotom.res.id, "new Promise((r) => chrome.tabs.query({}, (t) => r(t.filter((x) => x.url.startsWith('http')).map((x) => x.url))))");
  expect(tabs).toEqual([gameUrl('A')]); // a conta B não aparece para o cockpit de A
  expect(b.id).not.toBe(a.id);
  await app.close();
});

test('auditoria rodada 4: MV2 recusado; tabs.update não leva a conta para fora; desligar em conta parada tira da sessão', async () => {
  const { app, win } = await launch();
  // M1: Manifest V2 (com página de fundo) é recusado
  const mv2 = fs.mkdtempSync(path.join(os.tmpdir(), 'multideck-e2e-mv2-'));
  fs.writeFileSync(path.join(mv2, 'manifest.json'), JSON.stringify({ manifest_version: 2, name: 'Antiga', version: '1', background: { scripts: ['bg.js'] } }));
  fs.writeFileSync(path.join(mv2, 'bg.js'), "window.open('https://login-falso.example/');");
  await pickNext(app, mv2);
  await expect(win.evaluate(() => window.deck.analyzeExtension('folder'))).rejects.toThrow(/Manifest V3/);

  const { res } = await installFrom(app, win, 'folder', FIXTURE);
  const a = await win.evaluate((u) => window.deck.addAccount('A', u), gameUrl('A'));
  await expect.poll(() => okCount(win), { timeout: 20_000 }).toBe(1);
  await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, true), [res.id, a.id]);
  await expect.poll(() => marca(app, a.id).catch(() => null), { timeout: 15_000 }).toBe('sim');
  await win.evaluate(([e, acc]) => window.deck.openExtension(e, acc), [res.id, a.id]);
  await expect.poll(() => extWindow(app, res.id).then((w) => w?.url ?? null), { timeout: 10_000 }).toContain('painel.html');

  // B3: chrome.tabs.update({url}) da extensão. Para o mesmo site funciona (prova que a API navega)...
  const gameTabUpdate = (url) =>
    extResult(app, res.id, `new Promise((r) => chrome.tabs.query({}, (t) => { const g = t.find((x) => x.url.startsWith('http')); chrome.tabs.update(g.id, { url: ${JSON.stringify(url)} }, () => r(chrome.runtime.lastError?.message ?? 'ok')); }))`);
  const gameUrlNow = () => app.evaluate(({ webContents, session }, id) => webContents.getAllWebContents().find((w) => !w.isDestroyed() && w.session === session.fromPartition(`persist:acct-${id}`) && !w.getURL().startsWith('chrome-extension:'))?.getURL(), a.id);
  await gameTabUpdate(gameUrl('A2'));
  await expect.poll(gameUrlNow, { timeout: 10_000 }).toBe(gameUrl('A2'));
  // ...mas file:, data: e javascript: são parados (will-navigate não vê navegação do navegador; did-start-navigation vê)
  for (const bad of ['file:///C:/Windows/win.ini', 'data:text/html,<h1>falso</h1>', 'chrome://gpu/']) {
    await gameTabUpdate(bad);
    await win.waitForTimeout(700);
    expect(await gameUrlNow()).toBe(gameUrl('A2'));
  }

  // B2: conta parada + desligar a extensão → sai da sessão (nada fica carregado)
  await win.evaluate((id) => window.deck.updateAccount({ id, running: false }), a.id);
  const loadedIn = () => app.evaluate(({ session }, id) => session.fromPartition(`persist:acct-${id}`).extensions.getAllExtensions().length, a.id);
  expect(await loadedIn()).toBe(1);
  const off = await win.evaluate(([e, acc]) => window.deck.setExtensionEnabled(e, acc, false), [res.id, a.id]);
  expect(off.reloaded).toEqual([]);
  await expect.poll(loadedIn, { timeout: 5_000 }).toBe(0);
  await app.close();
});
