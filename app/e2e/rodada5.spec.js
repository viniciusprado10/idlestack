// Ponta a ponta das correções da auditoria da rodada 5 (segundo plano), no modo de teste quieto.
// docs/auditorias/rodada-3.md, "Rodada 5 — segundo plano".
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base; // http://127.0.0.1:porta/
let other; // mesmo servidor por "localhost": outro site
const hits = [];

const GAME = `<!doctype html><title>Jogo</title><h1>Jogo</h1>
<script>addEventListener('pagehide', () => {
  document.cookie = 'save=progresso; path=/; max-age=86400';
  navigator.sendBeacon('/tchau');
});</script>`;
const FRAME = `<!doctype html><title>Anúncio</title><script>window.__r = String(window.open('about:blank'));</script>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/favicon.ico') {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(req.url.startsWith('/frame') ? FRAME : req.url.startsWith('/popup') ? '<!doctype html><title>Popup</title>ok' : GAME);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  base = `http://127.0.0.1:${port}/`;
  other = `http://localhost:${port}/`;
});
test.afterAll(() => server?.close());

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-r5-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(userData = tmpDir()) {
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  // a janela já apareceu (ready-to-show): minimizar antes disso faria o reveal atrasado restaurá-la
  await expect.poll(() => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible())).toBe(true);
  return { app, win, userData };
}
const getState = (win) => win.evaluate(() => window.deck.getState());
const bg = (app) => app.evaluate(() => globalThis.__multideckBackground());
const okCount = (win) => getState(win).then((s) => Object.values(s.status).filter((x) => x.status === 'ok').length);
async function addGame(win, name = 'A', url = base) {
  const acc = await win.evaluate(([n, u]) => window.deck.addAccount(n, u), [name, url]);
  await expect.poll(() => getState(win).then((s) => s.status[acc.id]?.status), { timeout: 20_000 }).toBe('ok');
  return acc;
}
/** Roda JS na página do jogo (com userGesture do Blink: o que decide é a nossa trava, não o Chromium). */
const inGame = (app, code) =>
  app.evaluate(
    ({ webContents }, [url, js]) => webContents.getAllWebContents().find((w) => w.getURL().startsWith(url)).executeJavaScript(js, true),
    [base, code],
  );
/** Clique real (evento de entrada do sistema) na view do jogo. */
const click = (app) =>
  app.evaluate(({ webContents }, url) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().startsWith(url));
    wc.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
    wc.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
  }, base);
/** Popups (todas as BrowserWindow além da principal): url e visibilidade. */
const popups = (app) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()
      .filter((w) => !w.isDestroyed() && !w.webContents.getURL().includes('renderer/index.html'))
      .map((w) => ({ url: w.webContents.getURL(), visible: w.isVisible() })),
  );
const mainWin = (app, fn) =>
  app.evaluate(
    ({ BrowserWindow }, src) => new Function('w', `return (${src})(w)`)(BrowserWindow.getAllWindows().find((w) => w.webContents.getURL().includes('renderer/index.html'))),
    fn.toString(),
  );
/** Troca o diálogo nativo por uma resposta fixa e registra cada chamada. */
const stubDialog = (app, response) =>
  app.evaluate(({ dialog }, r) => {
    globalThis.__dialogs = [];
    dialog.showMessageBox = async (w, opts) => {
      globalThis.__dialogs.push({ title: opts?.title, minimized: w?.isMinimized?.() ?? null, visible: w?.isVisible?.() ?? null });
      return { response: r, checkboxChecked: false };
    };
  }, response);
const dialogs = (app) => app.evaluate(() => globalThis.__dialogs);

test('M2: popup só logo depois de um clique real na conta, nunca estacionada; about:blank sem navegar fecha', async () => {
  const { app, win } = await launch();
  await addGame(win);

  // sem gesto: nenhuma janela nova, nem do mesmo site
  expect(await inGame(app, `String(window.open('${base}popup', 'p1'))`)).toBe('null');
  await sleep(500);
  expect(await popups(app)).toEqual([]);

  // iframe de outro site abre about:blank sozinho: negado
  await inGame(app, `const f = document.createElement('iframe'); f.src = '${other}frame'; document.body.append(f); 1`);
  await sleep(1_500);
  expect(await popups(app)).toEqual([]);

  // clique real na conta: o popup do mesmo site abre e aparece
  await click(app);
  expect(await inGame(app, `String(window.open('${base}popup', 'p2', 'width=400,height=400') !== null)`)).toBe('true');
  await expect.poll(() => popups(app)).toEqual([{ url: `${base}popup`, visible: true }]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('/popup')).forEach((w) => w.close()));
  await expect.poll(() => popups(app)).toEqual([]);

  // about:blank + document.write (tela de login falsa sem barra de endereço): nunca aparece e fecha no prazo
  await click(app);
  await inGame(app, `window.__w = window.open('about:blank', 'p3', 'width=400,height=400'); window.__w.document.write('<h1>Entre com sua senha</h1><input type=password>'); 1`);
  await expect.poll(() => popups(app).then((p) => p.length)).toBe(1);
  expect((await popups(app))[0]).toEqual({ url: 'about:blank', visible: false });
  await expect.poll(() => popups(app), { timeout: 10_000 }).toEqual([]);

  // about:blank que navega para o mesmo site (fluxo comum de login): aparece depois de navegar
  await click(app);
  await inGame(app, `window.__w = window.open('', 'p4', 'width=400,height=400'); window.__w.location.href = '${base}popup?x=1'; 1`);
  await expect.poll(() => popups(app), { timeout: 10_000 }).toEqual([{ url: `${base}popup?x=1`, visible: true }]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().filter((w) => w.webContents.getURL().includes('/popup')).forEach((w) => w.close()));
  await expect.poll(() => popups(app)).toEqual([]);

  // estacionada (janela minimizada): mesmo logo depois de um clique, nada abre
  await click(app);
  await mainWin(app, (w) => w.minimize());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(true);
  expect(await inGame(app, `String(window.open('${base}popup', 'p5'))`)).toBe('null');
  await sleep(500);
  expect(await popups(app)).toEqual([]);
  await app.close();
});

test('M1/I-a: a janela de estacionamento volta para fora das telas e não entra em tela cheia', async () => {
  const { app, win } = await launch();
  await addGame(win);
  await mainWin(app, (w) => w.minimize());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(true);
  const offscreen = () =>
    app.evaluate(({ screen }) => {
      const p = globalThis.__multideckBackground().park;
      const hit = screen.getAllDisplays().some(({ bounds: b }) => p.bounds.x < b.x + b.width && p.bounds.x + p.bounds.width > b.x && p.bounds.y < b.y + b.height && p.bounds.y + p.bounds.height > b.y);
      return { hit, fullscreenable: p.fullscreenable };
    });
  expect(await offscreen()).toEqual({ hit: false, fullscreenable: false });

  // o Windows (ou uma troca de monitor) traz a janela para a tela: ela volta para fora
  await app.evaluate(({ BaseWindow, BrowserWindow }) => {
    const parkWindow = (B, W) => B.getAllWindows().find((w) => !W.getAllWindows().some((x) => x.id === w.id));
    const park = parkWindow(BaseWindow, BrowserWindow);
    park.setPosition(50, 50);
  });
  await expect.poll(() => offscreen().then((o) => o.hit), { timeout: 5_000 }).toBe(false);

  // evento de mudança de telas também confere a posição
  await app.evaluate(({ BaseWindow, BrowserWindow, screen }) => {
    const parkWindow = (B, W) => B.getAllWindows().find((w) => !W.getAllWindows().some((x) => x.id === w.id));
    const park = parkWindow(BaseWindow, BrowserWindow);
    park.removeAllListeners('move'); // só o listener de telas pode corrigir agora
    park.setPosition(60, 60);
    screen.emit('display-metrics-changed', {}, screen.getPrimaryDisplay(), ['bounds']);
  });
  await expect.poll(() => offscreen().then((o) => o.hit), { timeout: 5_000 }).toBe(false);

  // tela cheia pedida pela conta estacionada (com gesto): recusada; a janela principal continua minimizada e a de
  // estacionamento, fora da tela e sem tela cheia
  await inGame(app, `document.documentElement.requestFullscreen().then(() => (window.__fs = 'ok'), (e) => (window.__fs = e.name)); 1`);
  await sleep(1_500);
  expect(await inGame(app, 'document.fullscreenElement === null')).toBe(true);
  expect(await mainWin(app, (w) => ({ min: w.isMinimized(), fs: w.isFullScreen() }))).toEqual({ min: true, fs: false });
  expect((await bg(app)).parked).toBe(true);
  expect((await offscreen()).hit).toBe(false);
  expect(
    await app.evaluate(({ BaseWindow, BrowserWindow }) => BaseWindow.getAllWindows().find((w) => !BrowserWindow.getAllWindows().some((x) => x.id === w.id)).isFullScreen()),
  ).toBe(false);

  // (a volta da permissão ao sair do estacionamento está no teste unitário de configureSession)
  await app.close();
});

test('B1/B3: aviso na 1ª ida para a bandeja; diálogo de fechar com a janela restaurada', async () => {
  const { app, win } = await launch();
  await addGame(win);
  // B3: X com a janela minimizada (miniatura da barra de tarefas) → a janela volta antes do diálogo
  await stubDialog(app, 2); // Cancelar
  await mainWin(app, (w) => w.minimize());
  await expect.poll(() => mainWin(app, (w) => w.isMinimized())).toBe(true);
  await mainWin(app, (w) => w.close());
  await expect.poll(() => dialogs(app).then((d) => d.length)).toBe(1);
  expect(await dialogs(app)).toEqual([{ title: 'Fechar o IdleStack', minimized: false, visible: true }]);
  expect(await mainWin(app, (w) => w.isDestroyed())).toBe(false);

  // B1: 1ª vez que o X esconde na bandeja → 1 aviso; a 2ª vez, não
  expect((await bg(app)).trayNotices).toBe(0);
  await stubDialog(app, 0); // Continuar rodando na bandeja
  await mainWin(app, (w) => w.close());
  await expect.poll(() => mainWin(app, (w) => w.isVisible())).toBe(false);
  expect((await bg(app)).trayNotices).toBe(1);
  await mainWin(app, (w) => w.showInactive());
  await win.evaluate(() => window.deck.updateSettings({ closeBehavior: 'tray' }));
  await mainWin(app, (w) => w.close());
  await expect.poll(() => mainWin(app, (w) => w.isVisible())).toBe(false);
  expect((await bg(app)).trayNotices).toBe(1);
  await app.close();
});

test('B4: ligar o início com o Windows pela UI pede confirmação nativa', async () => {
  const { app, win } = await launch();
  await stubDialog(app, 1); // Cancelar
  await expect(win.evaluate(() => window.deck.updateSettings({ startWithWindows: true }))).rejects.toThrow(/não confirmado/);
  expect((await getState(win)).config.startWithWindows).toBe(false);
  expect(await app.evaluate(() => globalThis.__multideckLoginItem)).toEqual({ openAtLogin: false, args: ['--hidden'], name: 'IdleStack' });
  expect((await dialogs(app)).map((d) => d.title)).toEqual(['Iniciar com o Windows']);

  await stubDialog(app, 0); // confirmar
  await win.evaluate(() => window.deck.updateSettings({ startWithWindows: true }));
  expect((await getState(win)).config.startWithWindows).toBe(true);
  expect(await app.evaluate(() => globalThis.__multideckLoginItem)).toEqual({ openAtLogin: true, args: ['--hidden'], name: 'IdleStack' });
  // desligar e repetir o "ligado" não perguntam
  await stubDialog(app, 1);
  await win.evaluate(() => window.deck.updateSettings({ startWithWindows: true }));
  await win.evaluate(() => window.deck.updateSettings({ startWithWindows: false }));
  expect(await dialogs(app)).toEqual([]);
  await app.close();
});

test('B2: sair espera as páginas gravarem; fim de sessão do Windows grava o config', async () => {
  const userData = tmpDir();
  const { app, win } = await launch(userData);
  const a = await addGame(win, 'A');
  const b = await addGame(win, 'B', `${base}?b`);
  expect(await okCount(win)).toBe(2);

  // session-end: a troca de foco (gravação adiada 500 ms) vai para o disco na hora
  const target = (await getState(win)).config.focusedId === a.id ? b.id : a.id;
  await win.evaluate((id) => window.deck.focusAccount(id), target);
  await mainWin(app, (w) => w.emit('session-end', {}));
  expect(JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8')).focusedId).toBe(target);

  // sair: before-quit espera o pagehide das contas (o cookie gravado ao sair da página fica no disco)
  // (sai pelo app.quit do próprio app, como o Sair da bandeja; o close do Playwright fecha as páginas antes)
  hits.length = 0;
  const t0 = Date.now();
  const exited = new Promise((r) => app.process().once('exit', () => r(true)));
  await app.evaluate(({ app: a }) => {
    setTimeout(() => a.quit(), 50);
  });
  expect(await Promise.race([exited, sleep(15_000).then(() => false)])).toBe(true);
  expect(Date.now() - t0).toBeLessThan(10_000);
  expect(hits.filter((h) => h === '/tchau').length).toBe(2); // as duas contas rodaram o pagehide

  const again = await launch(userData);
  const cookies = await again.app.evaluate(({ session }, id) => session.fromPartition(`persist:acct-${id}`).cookies.get({ name: 'save' }), a.id);
  expect(cookies.map((c) => c.value)).toEqual(['progresso']);
  await again.app.close();
});

test('M3: em desenvolvimento (electron .) os ganchos de teste existem; a constante de build é de desenvolvimento', async () => {
  const { app } = await launch();
  expect(await app.evaluate(({ app: a }) => ({ defaultApp: process.defaultApp === true, packaged: a.isPackaged }))).toEqual({ defaultApp: true, packaged: false });
  expect(typeof (await bg(app))).toBe('object');
  await app.close();
});

