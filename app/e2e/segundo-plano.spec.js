// Fase 2: rodar em segundo plano (docs/ARQUITETURA.md, "Segundo plano").
// Electron real + página de teste em 127.0.0.1 que conta quadros de requestAnimationFrame (desenhando num canvas)
// e ticks de setInterval(100 ms). Medição de referência (Electron 45.6.2, sem estacionamento): minimizada, o
// rAF cai para ~1/s; escondida, segue normal. Com o estacionamento, minimizada segue no ritmo normal.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;

const PAGE = `<!doctype html><title>Contador</title><body style="margin:0;background:#123">
<canvas id="c" width="64" height="64"></canvas><input id="campo">
<script>
window.raf = 0; window.tick = 0;
const ctx = document.getElementById('c').getContext('2d');
function quadro() { window.raf++; ctx.fillStyle = 'hsl(' + (window.raf % 360) + ',60%,50%)'; ctx.fillRect(0, 0, 64, 64); requestAnimationFrame(quadro); }
requestAnimationFrame(quadro);
setInterval(() => { window.tick++; }, 100);
</script></body>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
});

test.afterAll(() => server?.close());

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-bg-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(userData = tmpDir(), extraArgs = []) {
  const app = await electron.launch({ args: ['.', ...extraArgs], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  await win.evaluate(() => {
    window.__m = [];
    window.deck.onMetrics((m) => window.__m.push(m));
  });
  return { app, win, userData };
}

const getState = (win) => win.evaluate(() => window.deck.getState());
/** Responde "sim" (botão 0) aos diálogos nativos do main. */
const acceptDialogs = (app) =>
  app.evaluate(({ dialog }) => {
    dialog.showMessageBox = async () => ({ response: 0, checkboxChecked: false });
  });
const bg = (app) => app.evaluate(() => globalThis.__multideckBackground());
const mainWin = (app, fn) => app.evaluate(({ BrowserWindow }, src) => new Function('w', `return (${src})(w)`)(BrowserWindow.getAllWindows()[0]), fn.toString());

/** Executa fn(wc, arg, view, host) com o webContents da conta, a view e a janela onde ela mora agora. */
function onAcc(app, id, fnSrc, arg) {
  return app.evaluate(
    async ({ webContents, session, BaseWindow, BrowserWindow }, [accId, src, a]) => {
      const ses = session.fromPartition(`persist:acct-${accId}`);
      const wc = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session === ses).sort((x, y) => y.id - x.id)[0];
      if (!wc) throw new Error(`conta ${accId} sem webContents`);
      let view = null;
      let host = null;
      for (const w of BaseWindow.getAllWindows()) {
        const v = w.contentView.children.find((c) => c.webContents === wc);
        if (v) {
          view = v;
          host = w === BrowserWindow.getAllWindows()[0] ? 'principal' : w.isFocusable() ? 'outra' : 'estacionamento';
        }
      }
      return new Function('wc', 'arg', 'view', 'host', `return (${src})(wc, arg, view, host);`)(wc, a, view, host);
    },
    [id, fnSrc, arg],
  );
}

const viewInfo = (app, id) =>
  onAcc(app, id, `(wc, _a, view, host) => ({ host, bounds: view?.getBounds() ?? null, visible: view?.getVisible() ?? null, zoom: wc.getZoomFactor(), focused: wc.isFocused(), wcId: wc.id })`);
const counters = (app, id) => onAcc(app, id, `(wc) => wc.executeJavaScript('({ raf: window.raf, tick: window.tick })', true)`);

/** Quadros de rAF e ticks de setInterval por segundo, medidos por `ms`. */
async function rate(app, id, ms = 3_000) {
  const a = await counters(app, id);
  const t0 = Date.now();
  await sleep(ms);
  const b = await counters(app, id);
  const s = (Date.now() - t0) / 1000;
  return { raf: (b.raf - a.raf) / s, tick: (b.tick - a.tick) / s };
}

/** Retângulo da célula da conta na UI (onde a view deve ficar). */
const cellRect = (win, id) =>
  win.$eval(`.view-host[data-account-id="${id}"]`, (h) => {
    const r = h.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  });
const winSize = (app) => mainWin(app, (w) => w.getContentSize());
/** A view está sobre a sua célula (±1 px); com a janela do mesmo tamanho, no mesmo retângulo de antes. */
async function expectSameSpot(app, win, id, beforeInfo, sizeBefore) {
  await expect
    .poll(async () => {
      const v = await viewInfo(app, id);
      if (!v.visible) return 'invisível';
      const cell = await cellRect(win, id);
      return ['x', 'y', 'width', 'height'].every((k) => Math.abs(v.bounds[k] - cell[k]) <= 1) ? 'na célula' : JSON.stringify({ view: v.bounds, cell });
    }, { timeout: 5_000 })
    .toBe('na célula');
  const size = await winSize(app);
  if (size[0] === sizeBefore[0] && size[1] === sizeBefore[1]) expect((await viewInfo(app, id)).bounds).toEqual(beforeInfo.bounds);
}

async function setupTwo(win) {
  // 1.3.0: estes testes medem o segundo plano SEM o 🎮 Modo jogo (que liga sozinho ao minimizar; ver modo-jogo.spec.js)
  await win.evaluate(() => window.deck.updateSettings({ closeBehavior: 'tray', gameMode: { auto: false, frozenSec: 2, runSec: 1 } }));
  const a = await win.evaluate((u) => window.deck.addAccount('Contador', u), `${base}a`);
  const b = await win.evaluate((u) => window.deck.addAccount('Outra', u), `${base}b`);
  await expect.poll(async () => Object.values((await getState(win)).status).filter((x) => x.status === 'ok').length, { timeout: 30_000 }).toBe(2);
  return { a: a.id, b: b.id };
}

test('minimizar e esconder na bandeja: rAF e setInterval seguem no ritmo normal; restaurar devolve retângulos, foco e zoom', async () => {
  const { app, win } = await launch();
  const { a, b } = await setupTwo(win);
  await win.evaluate((id) => window.deck.updateAccount({ id, fit: false, zoom: 1.25 }), b);
  await win.evaluate((id) => window.deck.focusAccount(id), a);
  await onAcc(app, a, `(wc) => wc.focus()`);
  await expect.poll(() => viewInfo(app, a).then((v) => v.focused)).toBe(true);
  await sleep(500);
  const before = { a: await viewInfo(app, a), b: await viewInfo(app, b) };
  const sizeBefore = await winSize(app);
  expect(before.a.host).toBe('principal');
  expect(before.b.zoom).toBeCloseTo(1.25);

  const normal = await rate(app, a);
  console.log(`[medição] normal: rAF ${normal.raf.toFixed(1)}/s, setInterval ${normal.tick.toFixed(1)}/s`);
  expect(normal.raf).toBeGreaterThan(30);
  expect((await bg(app)).power).toBe(true); // prevent-app-suspension com contas ligadas
  expect((await bg(app)).tray).toEqual({ tooltip: 'IdleStack: 2 contas ligadas' });

  // ---- minimizada
  await mainWin(app, (w) => w.minimize());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(true);
  expect((await viewInfo(app, a)).host).toBe('estacionamento');
  await sleep(500);
  const minimized = await rate(app, a);
  console.log(`[medição] minimizada (estacionada): rAF ${minimized.raf.toFixed(1)}/s, setInterval ${minimized.tick.toFixed(1)}/s`);
  expect(minimized.raf).toBeGreaterThan(normal.raf * 0.5);
  expect(minimized.tick).toBeGreaterThan(8);

  // métricas continuam (RAM da conta medida com a view estacionada)
  const n = await win.evaluate(() => window.__m.length);
  await expect.poll(() => win.evaluate((k) => window.__m.length > k, n), { timeout: 10_000 }).toBe(true);
  const last = await win.evaluate(() => window.__m.at(-1));
  expect(last.accounts[a].ramMB).toBeGreaterThan(0);
  expect(last.accounts[a].mainMB).toBeGreaterThan(0);
  // otimização leve funciona estacionada
  const opt = await win.evaluate((id) => window.deck.optimizeAccount(id, 'light'), a);
  expect(opt.mode).toBe('light');

  // ---- restaurar
  await mainWin(app, (w) => w.showInactive()); // restaura sem ativar (modo quieto dos e2e)
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(false);
  // foco de teclado ao restaurar: no modo quieto a janela nunca é ativada (sem foco do sistema), então isso é coberto em
  // test/segundo-plano.test.js; aqui vale o foco do deck (focusedId) abaixo
  const back = { a: await viewInfo(app, a), b: await viewInfo(app, b) };
  for (const id of ['a', 'b']) {
    expect(back[id].host).toBe('principal');
    expect(back[id].visible).toBe(before[id].visible);
    expect(back[id].zoom).toBeCloseTo(before[id].zoom);
    expect(back[id].wcId).toBe(before[id].wcId); // mesma página: nada recarregou
  }
  await expectSameSpot(app, win, a, before.a, sizeBefore);
  expect((await viewInfo(app, b)).visible).toBe(true);
  await expectSameSpot(app, win, b, before.b, sizeBefore);
  expect((await getState(win)).config.focusedId).toBe(a);

  // ---- fechar no X com closeBehavior 'tray': esconde, não encerra
  await mainWin(app, (w) => w.close());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(true);
  expect(await mainWin(app, (w) => ({ destroyed: w.isDestroyed(), visible: w.isVisible() }))).toEqual({ destroyed: false, visible: false });
  await sleep(500);
  const hidden = await rate(app, a);
  console.log(`[medição] na bandeja (estacionada): rAF ${hidden.raf.toFixed(1)}/s, setInterval ${hidden.tick.toFixed(1)}/s`);
  expect(hidden.raf).toBeGreaterThan(normal.raf * 0.5);
  expect(hidden.tick).toBeGreaterThan(8);

  await mainWin(app, (w) => w.showInactive());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(false);
  await expectSameSpot(app, win, b, before.b, sizeBefore);

  // desligar todas: sem bloqueio de suspensão
  for (const id of [a, b]) await win.evaluate((x) => window.deck.updateAccount({ id: x, running: false }), id);
  await expect.poll(() => bg(app).then((s) => s.power)).toBe(false);
  await app.close();
});

test("fechar no X com closeBehavior 'quit' encerra o app", async () => {
  const { app, win } = await launch();
  await win.evaluate(() => window.deck.updateSettings({ closeBehavior: 'quit' }));
  const exited = new Promise((r) => app.process().once('exit', () => r(true)));
  await app.evaluate(({ BrowserWindow }) => {
    setTimeout(() => BrowserWindow.getAllWindows()[0].close(), 50);
  });
  expect(await Promise.race([exited, sleep(15_000).then(() => false)])).toBe(true);
});

test('--hidden: a janela não aparece, as contas já sobem estacionadas e rodam; abrir traz tudo de volta', async () => {
  const first = await launch();
  const id = (await first.win.evaluate((u) => window.deck.addAccount('Contador', u), `${base}h`)).id;
  await first.win.evaluate(() => window.deck.updateSettings({ gameMode: { auto: false, frozenSec: 2, runSec: 1 } })); // 1.3.0: sem Modo jogo
  await acceptDialogs(first.app); // B4 (rodada 5): ligar o início com o Windows pede confirmação nativa
  await first.win.evaluate(() => window.deck.updateSettings({ startWithWindows: true }));
  expect(await first.app.evaluate(() => globalThis.__multideckLoginItem)).toEqual({ openAtLogin: true, args: ['--hidden'], name: 'IdleStack' });
  await first.app.close();

  const { app, win } = await launch(first.userData, ['--hidden']);
  await expect.poll(() => getState(win).then((s) => s.status[id]?.status), { timeout: 30_000 }).toBe('ok');
  expect(await mainWin(app, (w) => w.isVisible())).toBe(false);
  expect((await bg(app)).parked).toBe(true);
  expect((await viewInfo(app, id)).host).toBe('estacionamento');
  const r = await rate(app, id);
  console.log(`[medição] --hidden (estacionada desde o início): rAF ${r.raf.toFixed(1)}/s, setInterval ${r.tick.toFixed(1)}/s`);
  expect(r.raf).toBeGreaterThan(30);
  expect(r.tick).toBeGreaterThan(8);

  await mainWin(app, (w) => w.showInactive());
  await expect.poll(() => bg(app).then((s) => s.parked)).toBe(false);
  await expect.poll(() => viewInfo(app, id).then((v) => v.host === 'principal' && v.visible === true), { timeout: 10_000 }).toBe(true);
  await app.close();
});

test('Configurações (⚙): fechar no X e iniciar com o Windows', async () => {
  const { app, win } = await launch();
  expect((await getState(win)).config).toMatchObject({ closeBehavior: 'ask', startWithWindows: false });
  await win.click('#btn-settings');
  await expect(win.locator('#dlg-settings')).toBeVisible();
  await win.selectOption('#settings-close', 'tray');
  await win.check('#settings-login');
  await acceptDialogs(app); // B4 (rodada 5): confirmação nativa
  await win.click('#settings-submit');
  await expect(win.locator('#dlg-settings')).toBeHidden();
  expect((await getState(win)).config).toMatchObject({ closeBehavior: 'tray', startWithWindows: true });
  expect(await app.evaluate(() => globalThis.__multideckLoginItem)).toEqual({ openAtLogin: true, args: ['--hidden'], name: 'IdleStack' });
  await expect(win.evaluate(() => window.deck.updateSettings({ closeBehavior: 'sumir' }))).rejects.toThrow(/fechar inválida/);
  await app.close();
});
