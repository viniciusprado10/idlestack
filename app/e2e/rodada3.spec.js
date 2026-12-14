// Rodada 3: recursos por conta (RAM/CPU) e otimização de memória (docs/ARQUITETURA.md, "Contrato rodada 3").
// Electron real + "jogo" falso servido em 127.0.0.1 (nunca jogos ou contas reais).
// O jogo falso sabe criar lixo (memória pronta para a coleta) e memória viva sob comando, e guarda um
// token por carregamento: se o token muda, a página foi recarregada.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;
let port;
const requests = []; // { path, host, cookie }

// ~20 MB por bloco no V8 do Electron 45 (sonda do mestre: 40 blocos ≈ 790 MB).
const PAGE = `<!doctype html><title>Jogo falso</title><body style="margin:0;background:#234"><h1>Jogo idle de teste</h1>
<script>
window.token = Math.random().toString(36).slice(2);
window.estado = 41; window.estado++;
window.cont = 0; setInterval(() => { window.cont++; }, 100);
function bloco(i) { return new Array(1e6).fill(i).map((x) => ({ x })); }
window.fazLixo = (n) => { let l = []; for (let i = 0; i < n; i++) l.push(bloco(i)); l = null; return n; };
window.vivo = [];
window.fazVivo = (n) => { for (let i = 0; i < n; i++) window.vivo.push(bloco(i)); return window.vivo.length; };
const q = new URLSearchParams(location.search);
if (q.get('lixo')) window.fazLixo(Number(q.get('lixo')));
if (q.get('vivo')) window.fazVivo(Number(q.get('vivo')));
</script></body>`;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (req.url === '/favicon.ico') {
      res.writeHead(404);
      res.end();
      return;
    }
    requests.push({ path: req.url, host: req.headers.host, cookie: req.headers.cookie || '' });
    const headers = { 'content-type': 'text/html; charset=utf-8' };
    if (!/acct=/.test(req.headers.cookie || '')) {
      headers['set-cookie'] = `acct=${crypto.randomUUID()}; Path=/; Max-Age=86400; SameSite=Lax`;
    }
    res.writeHead(200, headers);
    res.end(PAGE);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  port = server.address().port;
  base = `http://127.0.0.1:${port}/`;
});

test.afterAll(() => server?.close());

const gameUrl = (name, query = '') => `${base}jogo/${name}${query}`;
const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-r3-'));

async function launch(userData = tmpDir()) {
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  // guarda todos os eventos `metrics` que a UI recebe
  await win.evaluate(() => {
    window.__m = [];
    window.deck.onMetrics((m) => window.__m.push(m));
  });
  return { app, win, userData };
}

const getState = (win) => win.evaluate(() => window.deck.getState());
const cfgOf = async (win) => (await getState(win)).config;
const statusOf = async (win, id) => (await getState(win)).status[id] ?? null;
const lastMetrics = (win) => win.evaluate(() => window.__m.at(-1) ?? null);

const okCount = (win) =>
  win.evaluate(() => window.deck.getState().then((s) => Object.values(s.status).filter((x) => x.status === 'ok').length));
/** Responde os diálogos nativos do main sem abrir janela (1.2.1: confirmação do Otimizar). */
async function stubDialog(app, answer) {
  await app.evaluate(({ dialog }, a) => {
    globalThis.__dialogCalls = 0;
    dialog.showMessageBox = async () => { globalThis.__dialogCalls++; return a; };
  }, answer);
}
const dialogCalls = (app) => app.evaluate(() => globalThis.__dialogCalls);

async function waitOk(win, n, timeout = 30_000) {
  await expect.poll(() => okCount(win), { timeout }).toBe(n);
}

async function addAccount(win, name, url = gameUrl(name), groupId) {
  return win.evaluate(([n, u, g]) => window.deck.addAccount(n, u, g), [name, url, groupId]);
}

/**
 * Executa fn(wc, arg, view) no main com o webContents da conta `id` (achado pela partição persist:acct-<id>;
 * se houver mais de um vivo — view antiga fechando — usa o mais novo).
 */
function onAcc(app, id, fnSrc, arg) {
  return app.evaluate(
    async ({ webContents, session, BrowserWindow }, [accId, src, a]) => {
      const ses = session.fromPartition(`persist:acct-${accId}`);
      const list = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session === ses);
      const wc = list.sort((x, y) => y.id - x.id)[0];
      if (!wc) throw new Error(`webContents da conta ${accId} não encontrado`);
      const view = BrowserWindow.getAllWindows()[0]?.contentView.children.find((v) => v.webContents === wc) ?? null;
      // eslint-disable-next-line no-new-func
      const fn = new Function('wc', 'arg', 'view', `return (${src})(wc, arg, view);`);
      return fn(wc, a, view);
    },
    [id, fnSrc, arg],
  );
}

/** JavaScript dentro da página da conta. */
const inGame = (app, id, js) => onAcc(app, id, '(wc, js) => wc.executeJavaScript(js, true)', js);

/** Efeitos reais da conta no main. */
const viewOf = (app, id) =>
  onAcc(
    app,
    id,
    `(wc, _a, view) => ({
      url: wc.getURL(),
      zoom: wc.getZoomFactor(),
      muted: wc.isAudioMuted(),
      focused: wc.isFocused(),
      debuggerAttached: wc.debugger.isAttached(),
      wcId: wc.id,
      bounds: view ? view.getBounds() : null,
      visible: view ? view.getVisible() : null,
    })`,
  );

const cookiesOf = (app, id) =>
  app.evaluate(({ session }, i) => session.fromPartition(`persist:acct-${i}`).cookies.get({}), id).then((list) =>
    list.map((c) => `${c.name}=${c.value}`).sort(),
  );

/** RAM da conta calculada de forma independente: processos distintos do wc (+ iframes) em app.getAppMetrics(). */
async function accountRamMB(app, id) {
  const pids = await onAcc(
    app,
    id,
    `(wc) => [...new Set([wc.getOSProcessId(), ...wc.mainFrame.framesInSubtree.map((f) => f.osProcessId)])].filter((p) => p > 0)`,
  );
  return app.evaluate(({ app: a }, list) => {
    const metrics = a.getAppMetrics();
    const kb = (m) => (typeof m.memory.privateBytes === 'number' ? m.memory.privateBytes : m.memory.workingSetSize);
    const own = metrics.filter((m) => list.includes(m.pid));
    return {
      ramMB: Math.round(own.reduce((s, m) => s + kb(m), 0) / 1024),
      appMB: Math.round(metrics.reduce((s, m) => s + kb(m), 0) / 1024),
      found: own.length,
      pids: list,
    };
  }, pids);
}

/** Conta quantas vezes a página da conta começou a carregar desde agora (did-start-loading). */
async function watchLoads(app, id) {
  await onAcc(
    app,
    id,
    `(wc) => {
      globalThis.__loads ??= {};
      globalThis.__loads[wc.id] = 0;
      wc.on('did-start-loading', () => { globalThis.__loads[wc.id]++; });
      return wc.id;
    }`,
  );
}
const loadsOf = (app, id) => onAcc(app, id, '(wc) => globalThis.__loads?.[wc.id] ?? null');

async function waitRamAbove(win, id, mb, timeout = 20_000) {
  await expect.poll(async () => (await lastMetrics(win))?.accounts?.[id]?.ramMB ?? 0, { timeout }).toBeGreaterThan(mb);
}

// ------------------------------------------------------------------------------------------- 1. métricas

test('métricas: evento a cada ~2 s, RAM por conta > 0, UI mostra os números e eles batem com getAppMetrics', async () => {
  test.setTimeout(90_000);
  const { app, win } = await launch();
  const a = await addAccount(win, 'MA');
  const b = await addAccount(win, 'MB');
  await waitOk(win, 2);

  // espera 5 eventos e confere o ritmo pelo campo `at`
  await expect.poll(() => win.evaluate(() => window.__m.length), { timeout: 20_000 }).toBeGreaterThanOrEqual(6);
  const all = await win.evaluate(() => window.__m);
  const recent = all.slice(-5);
  const gaps = recent.slice(1).map((m, i) => m.at - recent[i].at);
  for (const g of gaps) {
    expect(g).toBeGreaterThan(1_500);
    expect(g).toBeLessThan(2_700);
  }
  const avg = gaps.reduce((s, g) => s + g, 0) / gaps.length;
  expect(Math.abs(avg - 2_000)).toBeLessThan(300);

  const last = recent.at(-1);
  expect(last.cores).toBe(os.availableParallelism()); // mesma máquina
  expect(last.app.ramMB).toBeGreaterThan(0);
  for (const id of [a.id, b.id]) {
    const m = last.accounts[id];
    expect(m, `métricas da conta ${id}`).toBeTruthy();
    expect(m.ramMB).toBeGreaterThan(0);
    expect(m.cpu).toBeGreaterThanOrEqual(0);
    expect(m.cpu).toBeLessThanOrEqual(100);
    expect(m.limitMB).toBeNull();
    expect(m.level).toBe('ok');
  }
  // o total do app inclui as contas (e GPU, principal, UI)
  expect(last.app.ramMB).toBeGreaterThanOrEqual(last.accounts[a.id].ramMB + last.accounts[b.id].ramMB);

  // os números batem com app.getAppMetrics() somando os processos da conta (amostras próximas no tempo)
  for (const id of [a.id, b.id]) {
    const mine = await accountRamMB(app, id);
    expect(mine.found).toBeGreaterThan(0);
    const ev = (await lastMetrics(win)).accounts[id].ramMB;
    expect(Math.abs(ev - mine.ramMB), `evento ${ev} MB × getAppMetrics ${mine.ramMB} MB`).toBeLessThanOrEqual(
      Math.max(25, mine.ramMB * 0.2),
    );
  }
  const mineApp = await accountRamMB(app, a.id);
  const evApp = (await lastMetrics(win)).app.ramMB;
  expect(Math.abs(evApp - mineApp.appMB)).toBeLessThanOrEqual(Math.max(60, mineApp.appMB * 0.2));

  // as duas contas têm processos distintos (isolamento: cada uma o seu)
  const pa = (await accountRamMB(app, a.id)).pids;
  const pb = (await accountRamMB(app, b.id)).pids;
  expect(pa.some((p) => pb.includes(p))).toBe(false);

  // UI: célula "RAM … · CPU …", barra lateral com RAM, barra de cima com o total
  const usageRe = /^RAM \d+(,\d)? (MB|GB) · CPU \d+(,\d)?%$/;
  for (const id of [a.id, b.id]) {
    await expect(win.locator(`.cell[data-id="${id}"] .usage`)).toBeVisible();
    await expect(win.locator(`.cell[data-id="${id}"] .usage .usage-text`)).toHaveText(usageRe);
    await expect(win.locator(`li.account[data-id="${id}"] .ram`)).toBeVisible();
    await expect(win.locator(`li.account[data-id="${id}"] .ram`)).toHaveText(/^RAM \d+(,\d)? (MB|GB)$/);
  }
  await expect(win.locator('#app-usage')).toBeVisible();
  await expect(win.locator('#app-usage')).toHaveText(usageRe);

  // o texto da célula é exatamente o do último evento recebido (mesma amostra)
  await expect
    .poll(async () =>
      win.evaluate((id) => {
        const m = window.__m.at(-1).accounts[id];
        const text = document.querySelector(`.cell[data-id="${id}"] .usage-text`).textContent;
        const side = document.querySelector(`li.account[data-id="${id}"] .ram`).textContent;
        return text.startsWith(`RAM ${m.ramMB} MB · CPU`) && side === `RAM ${m.ramMB} MB`;
      }, a.id),
    )
    .toBe(true);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 2. níveis

test('níveis: perto do limite = warn, acima = over (classe, ícone e texto "acima do limite")', async () => {
  test.setTimeout(90_000);
  const { app, win } = await launch();
  const acc = await addAccount(win, 'NV', gameUrl('NV', '?vivo=20'));
  await waitOk(win, 1);
  await waitRamAbove(win, acc.id, 300);
  const ram = (await lastMetrics(win)).accounts[acc.id].ramMB;

  // warn: RAM entre 80% e 100% do limite
  const warnLimit = Math.min(16384, Math.max(256, Math.round(ram * 1.1)));
  await win.evaluate(([id, l]) => window.deck.updateAccount({ id, memLimitMB: l }), [acc.id, warnLimit]);
  await expect.poll(async () => (await lastMetrics(win)).accounts[acc.id], { timeout: 10_000 }).toMatchObject({
    limitMB: warnLimit,
    level: 'warn',
  });
  const usage = win.locator(`.cell[data-id="${acc.id}"] .usage`);
  await expect(usage).toHaveClass(/lvl-warn/);
  await expect(usage.locator('.usage-level')).toHaveText(/perto do limite/);
  await expect(usage.locator('.lvl-icon')).toHaveText(/▲/);
  await expect(win.locator(`li.account[data-id="${acc.id}"] .ram`)).toHaveClass(/lvl-warn/);

  // over: limite 256 com ~400 MB vivos
  await win.evaluate((id) => window.deck.updateAccount({ id, memLimitMB: 256 }), acc.id);
  await expect.poll(async () => (await lastMetrics(win)).accounts[acc.id], { timeout: 10_000 }).toMatchObject({
    limitMB: 256,
    level: 'over',
  });
  await expect(usage).toHaveClass(/lvl-over/);
  await expect(usage.locator('.usage-level')).toHaveText(/acima do limite de 256 MB/);
  await expect(usage).toHaveAttribute('title', /acima do limite/);
  await expect(usage.locator('.lvl-icon')).toHaveText(/⚠/);
  const side = win.locator(`li.account[data-id="${acc.id}"] .ram`);
  await expect(side).toHaveClass(/lvl-over/);
  await expect(side).toHaveText(/^⚠ RAM/);
  await expect(side).toHaveAttribute('title', /acima do limite/);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 3. botão 🧹 = reinício (1.2.1)

test('botão 🧹: confirma, reinicia a conta num processo novo e libera a memória; "não perguntar de novo" vale', async () => {
  test.setTimeout(120_000);
  const { app, win } = await launch();
  const acc = await addAccount(win, 'BT');
  await waitOk(win, 1);
  await win.waitForTimeout(500);
  const token = await inGame(app, acc.id, 'window.token');
  await inGame(app, acc.id, 'window.fazLixo(30)');
  await waitRamAbove(win, acc.id, 300);
  const btn = win.locator(`.cell[data-id="${acc.id}"] .optimize`);

  // cancelar: nada acontece
  await stubDialog(app, { response: 1, checkboxChecked: false });
  await btn.click();
  await expect.poll(() => dialogCalls(app)).toBe(1);
  await win.waitForTimeout(800);
  expect((await statusOf(win, acc.id)).lastOptimization ?? null).toBeNull();
  expect(await inGame(app, acc.id, 'window.token')).toBe(token);

  // confirmar com "não perguntar de novo": reinicia (página nova) e a RAM cai
  await stubDialog(app, { response: 0, checkboxChecked: true });
  await btn.click();
  await expect(win.locator(`.cell[data-id="${acc.id}"] .opt-result`)).toHaveText(/liberou \d+(,\d)? (MB|GB)/, { timeout: 30_000 });
  const st = await statusOf(win, acc.id);
  expect(st.lastOptimization).toMatchObject({ mode: 'full', reason: 'manual' });
  expect(st.lastOptimization.beforeMB - st.lastOptimization.afterMB).toBeGreaterThan(200);
  await waitOk(win, 1);
  await expect.poll(() => inGame(app, acc.id, 'window.token').catch(() => token), { timeout: 15_000 }).not.toBe(token);
  expect(await app.evaluate(() => globalThis.__dialogCalls)).toBe(1);
  // a escolha foi salva: a próxima vez não pergunta
  await stubDialog(app, { response: 1, checkboxChecked: false });
  await win.waitForTimeout(31_000); // intervalo mínimo entre reinícios manuais (B3)
  await btn.click();
  await expect.poll(async () => (await statusOf(win, acc.id)).lastOptimization.at, { timeout: 30_000 }).toBeGreaterThan(st.lastOptimization.at);
  expect(await dialogCalls(app)).toBe(0);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 4. otimização leve manual

test('otimização leve manual (API):  RAM cai, página não recarrega, depurador desanexado', async () => {
  test.setTimeout(120_000);
  const { app, win } = await launch();
  const acc = await addAccount(win, 'LV');
  await waitOk(win, 1);
  await win.waitForTimeout(500);
  const token = await inGame(app, acc.id, 'window.token');
  expect(await inGame(app, acc.id, 'window.estado')).toBe(42);
  await watchLoads(app, acc.id);
  const urlBefore = (await viewOf(app, acc.id)).url;

  // --- pela API (o botão 🧹 faz a completa desde a 1.2.1; a leve segue na API e no modo automático)
  await inGame(app, acc.id, 'window.fazLixo(30)');
  await waitRamAbove(win, acc.id, 300);
  const cont1 = await inGame(app, acc.id, 'window.cont');
  await win.evaluate((id) => window.deck.optimizeAccount(id, 'light'), acc.id);
  const lightAt = Date.now(); // B3 (auditoria rodada 3): 10 s entre otimizações leves manuais da mesma conta
  const st1 = await statusOf(win, acc.id);
  expect(st1.lastOptimization).toMatchObject({ mode: 'light', reason: 'manual' });
  expect(st1.lastOptimization.beforeMB).toBeGreaterThan(300);
  expect(st1.lastOptimization.beforeMB - st1.lastOptimization.afterMB).toBeGreaterThan(200);
  // dica do botão com o último resultado
  await expect(win.locator(`.cell[data-id="${acc.id}"] .optimize`)).toHaveAttribute('title', /Última \(manual\): liberou/);

  // a página continua a mesma: mesmo token/estado, contador seguiu contando, nenhum did-start-loading
  expect(await inGame(app, acc.id, 'window.token')).toBe(token);
  expect(await inGame(app, acc.id, 'window.estado')).toBe(42);
  expect(await inGame(app, acc.id, 'window.cont')).toBeGreaterThan(cont1);
  expect(await loadsOf(app, acc.id)).toBe(0);
  let v = await viewOf(app, acc.id);
  expect(v.debuggerAttached).toBe(false);
  expect(v.url).toBe(urlBefore);

  // a medição seguinte também mostra a queda
  await expect
    .poll(async () => (await lastMetrics(win)).accounts[acc.id].ramMB, { timeout: 10_000 })
    .toBeLessThan(st1.lastOptimization.beforeMB - 200);

  // --- de novo pela API window.deck.optimizeAccount(id, 'light')
  await inGame(app, acc.id, 'window.fazLixo(30)');
  await waitRamAbove(win, acc.id, 300);
  const cont2 = await inGame(app, acc.id, 'window.cont');
  await win.waitForTimeout(Math.max(0, lightAt + 10_500 - Date.now()));
  const r = await win.evaluate((id) => window.deck.optimizeAccount(id, 'light'), acc.id);
  expect(r.mode).toBe('light');
  expect(r.beforeMB).toBeGreaterThan(300);
  expect(r.beforeMB - r.afterMB).toBeGreaterThan(200);
  expect(await inGame(app, acc.id, 'window.token')).toBe(token);
  expect(await inGame(app, acc.id, 'window.cont')).toBeGreaterThan(cont2);
  expect(await loadsOf(app, acc.id)).toBe(0);
  v = await viewOf(app, acc.id);
  expect(v.debuggerAttached).toBe(false);
  expect((await statusOf(win, acc.id)).status).toBe('ok');

  // modo inválido é recusado
  await expect(win.evaluate((id) => window.deck.optimizeAccount(id, 'turbo'), acc.id)).rejects.toThrow(/modo/);

  // antes do intervalo mínimo, a manual é recusada com mensagem legível (B3)
  await expect(win.evaluate((id) => window.deck.optimizeAccount(id, 'light'), acc.id)).rejects.toThrow(/aguarde \d+ s para otimizar/);
  await win.waitForTimeout(10_500);

  // depurador já anexado por outro: a leve recusa e NÃO desanexa o depurador de quem estava usando
  await onAcc(app, acc.id, `(wc) => { wc.debugger.attach('1.3'); return wc.debugger.isAttached(); }`);
  await expect(win.evaluate((id) => window.deck.optimizeAccount(id, 'light'), acc.id)).rejects.toThrow(/depurador/);
  expect((await viewOf(app, acc.id)).debuggerAttached).toBe(true);
  await onAcc(app, acc.id, '(wc) => { wc.debugger.detach(); return true; }');

  // duas otimizações ao mesmo tempo na mesma conta: a 2ª é recusada, a 1ª conclui, depurador desanexado
  const both = await win.evaluate((id) =>
    Promise.allSettled([window.deck.optimizeAccount(id, 'light'), window.deck.optimizeAccount(id, 'light')]).then((rs) =>
      rs.map((r) => (r.status === 'fulfilled' ? 'ok' : r.reason.message)),
    ), acc.id);
  expect(both[0]).toBe('ok');
  expect(both[1]).toMatch(/já está sendo otimizada/);
  expect((await viewOf(app, acc.id)).debuggerAttached).toBe(false);
  expect(await loadsOf(app, acc.id)).toBe(0);

  // conta desligada: some da medição e da UI; otimizar é recusado com mensagem clara
  await win.evaluate((id) => window.deck.updateAccount({ id, running: false }), acc.id);
  await expect.poll(async () => (await lastMetrics(win)).accounts[acc.id] ?? null, { timeout: 10_000 }).toBeNull();
  await expect(win.locator(`li.account[data-id="${acc.id}"] .ram`)).toBeHidden();
  await expect(win.evaluate((id) => window.deck.optimizeAccount(id, 'light'), acc.id)).rejects.toThrow(/desligada/);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 4. preservação

test('preservação: otimização completa e reinício do app mantêm URL, zoom, som, grupo, ordem, limite, lugar, foco e login', async () => {
  test.setTimeout(150_000);
  const userData = tmpDir();
  let { app, win } = await launch(userData);

  const g = await win.evaluate(() => window.deck.addGroup('Principais'));
  const x = await addAccount(win, 'PX', gameUrl('PX'), g.id);
  const y = await addAccount(win, 'PY', gameUrl('PY'));
  const t = await addAccount(win, 'PT', gameUrl('PT'), g.id);
  await waitOk(win, 3);
  await win.waitForTimeout(1_000);

  // configuração completa da conta-alvo T
  await win.evaluate(([id]) => window.deck.moveAccount(id, 1), [t.id]); // 2ª na ordem: X, T, Y
  await win.evaluate((id) => window.deck.updateAccount({ id, fit: false, zoom: 0.7, muted: true, memLimitMB: 1024 }), t.id);
  await win.evaluate(() => window.deck.updateSettings({ audioMode: 'all' }));
  await win.evaluate(() => window.deck.setLayout('grid'));
  await win.evaluate((gid) => window.deck.setViewGroup(gid), g.id);
  await win.evaluate((id) => window.deck.focusAccount(id), t.id);

  let cfg = await cfgOf(win);
  expect(cfg.accounts.map((a) => a.id)).toEqual([x.id, t.id, y.id]);
  expect(cfg.focusedId).toBe(t.id);
  expect(cfg.viewGroupId).toBe(g.id);
  expect(cfg.accounts[1]).toMatchObject({ groupId: g.id, fit: false, zoom: 0.7, muted: true, memLimitMB: 1024 });

  // navega para uma subpágina com hash do mesmo site
  const deepUrl = `${base}jogo/PT/sub#/batalha`;
  await inGame(app, t.id, "setTimeout(() => { location.href = '/jogo/PT/sub#/batalha'; }, 0); 1");
  await expect.poll(async () => (await viewOf(app, t.id)).url, { timeout: 15_000 }).toBe(deepUrl);
  await waitOk(win, 3);

  // efeitos antes: zoom 0.7, mudo, visível no 2º lugar da grade filtrada; Y fora da grade
  await expect.poll(async () => (await viewOf(app, t.id)).zoom).toBeCloseTo(0.7, 2);
  let before = await viewOf(app, t.id);
  expect(before.muted).toBe(true);
  expect(before.visible).toBe(true);
  expect((await viewOf(app, x.id)).muted).toBe(false); // modo 'all': só T está muda
  expect((await viewOf(app, y.id)).visible).toBe(false);
  const xBounds = (await viewOf(app, x.id)).bounds;
  // T é a 2ª célula: à direita de X ou abaixo dela, conforme as colunas automáticas
  expect(before.bounds.x > xBounds.x || before.bounds.y > xBounds.y).toBe(true);
  // e a view de T fica exatamente sobre a 2ª célula da grade
  const hostT = await win.$eval(`.view-host[data-account-id="${t.id}"]`, (h) => {
    const r = h.getBoundingClientRect();
    return { x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width), height: Math.round(r.height) };
  });
  for (const k of ['x', 'y', 'width', 'height']) expect(Math.abs(before.bounds[k] - hostT[k])).toBeLessThanOrEqual(1);

  // foco de teclado na conta T (para conferir que a completa o devolve)
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  await onAcc(app, t.id, '(wc) => { wc.focus(); return true; }');
  await win.waitForTimeout(300);
  before = await viewOf(app, t.id);
  const cookiesBefore = await cookiesOf(app, t.id);
  expect(cookiesBefore.some((c) => c.startsWith('acct='))).toBe(true);
  const tokenBefore = await inGame(app, t.id, 'window.token');
  cfg = await cfgOf(win);
  const reqMark = requests.length;

  // --- otimização completa
  const r = await win.evaluate((id) => window.deck.optimizeAccount(id, 'full'), t.id);
  expect(r.mode).toBe('full');
  await waitOk(win, 3);
  await expect.poll(async () => (await viewOf(app, t.id)).wcId).not.toBe(before.wcId); // view nova de fato
  expect(await inGame(app, t.id, 'window.token')).not.toBe(tokenBefore); // a página foi recriada

  await expect.poll(async () => (await viewOf(app, t.id)).url).toBe(deepUrl);
  await expect.poll(async () => (await viewOf(app, t.id)).zoom).toBeCloseTo(0.7, 2);
  let after = await viewOf(app, t.id);
  expect(after.muted).toBe(true);
  expect(after.visible).toBe(true);
  expect(after.bounds).toEqual(before.bounds);
  expect(before.focused).toBe(true);
  await expect.poll(async () => (await viewOf(app, t.id)).focused).toBe(true);
  expect((await viewOf(app, x.id)).muted).toBe(false);
  expect((await viewOf(app, y.id)).visible).toBe(false);
  expect(await cookiesOf(app, t.id)).toEqual(cookiesBefore);
  // o jogo recebeu o mesmo cookie de login na recarga (nenhum login novo)
  const reloadReq = requests.slice(reqMark).find((q) => q.path === '/jogo/PT/sub');
  expect(reloadReq, 'requisição da página recriada').toBeTruthy();
  expect(reloadReq.cookie).toContain(cookiesBefore.find((c) => c.startsWith('acct=')));
  expect(await cfgOf(win)).toEqual(cfg); // nada do config mudou
  const st = await statusOf(win, t.id);
  expect(st.lastOptimization).toMatchObject({ mode: 'full', reason: 'manual' });
  await expect(win.locator(`.cell[data-id="${t.id}"]`)).toHaveClass(/focused/);
  expect(await win.$$eval('#stage .cell', (els) => els.map((e) => e.dataset.id))).toEqual([x.id, t.id]);
  // a view antiga saiu da janela (nenhuma view sobrando) e a medição segue o processo novo
  expect(await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.length)).toBe(3);
  await expect
    .poll(async () => {
      const m = (await lastMetrics(win))?.accounts?.[t.id];
      const mine = await accountRamMB(app, t.id);
      return Boolean(m && m.ramMB > 0 && mine.found > 0 && Math.abs(m.ramMB - mine.ramMB) <= Math.max(25, mine.ramMB * 0.2));
    }, { timeout: 10_000 })
    .toBe(true);

  // completa numa conta fora do filtro (invisível): continua invisível e a grade não muda
  const yBefore = await viewOf(app, y.id);
  await win.evaluate((id) => window.deck.optimizeAccount(id, 'full'), y.id);
  await waitOk(win, 3);
  await expect.poll(async () => (await viewOf(app, y.id)).wcId).not.toBe(yBefore.wcId);
  expect((await viewOf(app, y.id)).visible).toBe(false);
  expect((await viewOf(app, t.id)).bounds).toEqual(before.bounds);
  expect((await viewOf(app, t.id)).visible).toBe(true);
  expect(await cfgOf(win)).toEqual(cfg);

  // --- reinício do app com a mesma pasta
  await app.close();
  ({ app, win } = await launch(userData));
  await waitOk(win, 3, 40_000);
  expect(await cfgOf(win)).toEqual(cfg);
  await expect.poll(async () => (await viewOf(app, t.id)).bounds, { timeout: 15_000 }).toEqual(before.bounds);
  await expect.poll(async () => (await viewOf(app, t.id)).zoom).toBeCloseTo(0.7, 2);
  after = await viewOf(app, t.id);
  expect(after.muted).toBe(true);
  expect(after.visible).toBe(true);
  // a URL configurada é reaberta (a subpágina não é persistida entre execuções — ver relatório)
  expect(after.url.startsWith(gameUrl('PT'))).toBe(true);
  expect((await viewOf(app, x.id)).muted).toBe(false);
  expect((await viewOf(app, x.id)).bounds).toEqual(xBounds);
  expect((await viewOf(app, y.id)).visible).toBe(false);
  expect(await cookiesOf(app, t.id)).toEqual(cookiesBefore);
  await expect(win.locator(`.cell[data-id="${t.id}"]`)).toHaveClass(/focused/);
  expect(await win.$$eval('#stage .cell', (els) => els.map((e) => e.dataset.id))).toEqual([x.id, t.id]);
  expect(await win.$$eval('#groups li.account', (els) => els.map((e) => e.dataset.id))).toEqual(
    expect.arrayContaining([x.id, t.id, y.id]),
  );
  // limite de RAM chega às métricas depois do reinício
  await expect.poll(async () => (await lastMetrics(win))?.accounts?.[t.id]?.limitMB ?? null, { timeout: 10_000 }).toBe(1024);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 5. full fora do site

test('otimização completa com a página atual em outro site volta para a URL configurada', async () => {
  test.setTimeout(90_000);
  const { app, win } = await launch();
  const acc = await addAccount(win, 'FS');
  await waitOk(win, 1);
  const cookiesBefore = await cookiesOf(app, acc.id);
  // localhost ≠ 127.0.0.1 para isSameSite: outro site (a navegação http é permitida pelo deck)
  const other = `http://localhost:${port}/fora`;
  await inGame(app, acc.id, `setTimeout(() => { location.href = ${JSON.stringify(other)}; }, 0); 1`);
  await expect.poll(async () => (await viewOf(app, acc.id)).url, { timeout: 15_000 }).toBe(other);
  await waitOk(win, 1);
  const r = await win.evaluate((id) => window.deck.optimizeAccount(id, 'full'), acc.id);
  expect(r.mode).toBe('full');
  await expect.poll(async () => (await viewOf(app, acc.id)).url, { timeout: 15_000 }).toBe(gameUrl('FS'));
  await waitOk(win, 1);
  // a partição é a mesma: cookies de 127.0.0.1 continuam lá
  const after = await cookiesOf(app, acc.id);
  for (const c of cookiesBefore) expect(after).toContain(c);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 6. automática

test('automática: limite 256 + página com lixo → light automática em ≤ 20 s e a RAM cai (sem recarregar)', async () => {
  test.setTimeout(90_000);
  const { app, win } = await launch();
  await win.evaluate(() => window.deck.updateSettings({ defaultMemLimitMB: 256 }));
  const acc = await addAccount(win, 'AL', gameUrl('AL', '?lixo=30'));
  expect(acc.memLimitMB).toBe(256);
  await waitOk(win, 1);
  const t0 = Date.now();
  const token = await inGame(app, acc.id, 'window.token');
  await expect
    .poll(async () => (await statusOf(win, acc.id))?.lastOptimization?.reason ?? null, { timeout: 20_000, intervals: [250] })
    .toBe('auto');
  const elapsed = Date.now() - t0;
  const last = (await statusOf(win, acc.id)).lastOptimization;
  expect(last.mode).toBe('light');
  expect(last.beforeMB).toBeGreaterThan(256);
  expect(last.afterMB).toBeLessThan(last.beforeMB - 150);
  expect(elapsed).toBeLessThanOrEqual(20_000);
  expect(await inGame(app, acc.id, 'window.token')).toBe(token); // não recarregou
  expect((await viewOf(app, acc.id)).debuggerAttached).toBe(false);
  await expect.poll(async () => (await lastMetrics(win)).accounts[acc.id].level, { timeout: 10_000 }).toBe('ok');
  // a dica do botão conta que foi automática
  await expect(win.locator(`.cell[data-id="${acc.id}"] .optimize`)).toHaveAttribute('title', /Última \(automática\)/);
  await app.close();
});

test('automática: memória viva que não cai escala para full (conta parada); conta em uso fica só na nota', async () => {
  // Espera real de 30 s entre a light e a full (AUTO.FULL_AFTER_LIGHT_MS) + 6 s de amostras + carga.
  test.setTimeout(150_000);
  const { app, win } = await launch();
  await win.evaluate(() => window.deck.updateSettings({ defaultMemLimitMB: 256 }));
  const idle = await addAccount(win, 'AP', gameUrl('AP', '?vivo=20'));
  const used = await addAccount(win, 'AU', gameUrl('AU', '?vivo=20'));
  await waitOk(win, 2);
  const idleToken = await inGame(app, idle.id, 'window.token');
  const usedToken = await inGame(app, used.id, 'window.token');
  // clique do usuário na conta "em uso" (input-event mouseDown → noteInput)
  await onAcc(
    app,
    used.id,
    `async (wc) => {
      wc.sendInputEvent({ type: 'mouseDown', x: 50, y: 50, button: 'left', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: 50, y: 50, button: 'left', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 100));
      return true;
    }`,
  );
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(used.id); // o clique chegou

  // 1º passo: light automática nas duas
  for (const id of [idle.id, used.id]) {
    await expect
      .poll(async () => (await statusOf(win, id))?.lastOptimization, { timeout: 20_000 })
      .toMatchObject({ mode: 'light', reason: 'auto' });
  }
  // 2º passo (~30 s depois): full na conta parada
  await expect
    .poll(async () => (await statusOf(win, idle.id))?.lastOptimization?.mode ?? null, { timeout: 60_000, intervals: [1_000] })
    .toBe('full');
  expect((await statusOf(win, idle.id)).lastOptimization.reason).toBe('auto');
  await waitOk(win, 2);
  expect(await inGame(app, idle.id, 'window.token')).not.toBe(idleToken); // a view foi recriada

  // conta em uso: nota "aguardando você parar de usar esta conta" e nada de full
  await expect
    .poll(async () => (await statusOf(win, used.id))?.autoNote ?? null, { timeout: 15_000 })
    .toBe('aguardando você parar de usar esta conta');
  const note = win.locator(`.cell[data-id="${used.id}"] .auto-note`);
  await expect(note).toBeVisible();
  await expect(note).toHaveText(/aguardando você parar de usar esta conta/);
  expect((await statusOf(win, used.id)).lastOptimization.mode).toBe('light');
  expect(await inGame(app, used.id, 'window.token')).toBe(usedToken);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 7. otimizar todas

test('"Otimizar todas": progresso, resultado por conta e resumo', async () => {
  test.setTimeout(90_000);
  const { app, win } = await launch();
  const a = await addAccount(win, 'TA');
  const b = await addAccount(win, 'TB');
  await waitOk(win, 2);
  await inGame(app, a.id, 'window.fazLixo(25)');
  await inGame(app, b.id, 'window.fazLixo(25)');
  await waitRamAbove(win, a.id, 250);
  await waitRamAbove(win, b.id, 250);
  await stubDialog(app, { response: 0, checkboxChecked: false });
  const btn = win.locator('#btn-optimize-all');
  await expect(btn).toBeEnabled();
  await btn.click();
  await expect(btn).toHaveText(/Otimizando [12]\/2…/);
  await expect(btn).toHaveAttribute('aria-busy', 'true');
  await expect(btn).toHaveText(/Otimizando 2\/2…/, { timeout: 15_000 });
  await expect(win.locator('#optimize-all-status')).toHaveText(/^Liberou \d+(,\d)? (MB|GB) em 2 contas$/, { timeout: 20_000 });
  await expect(btn).toHaveText('🧹 Otimizar todas');
  await expect(btn).toHaveAttribute('aria-busy', 'false');
  for (const id of [a.id, b.id]) {
    const st = await statusOf(win, id);
    expect(st.lastOptimization).toMatchObject({ mode: 'full', reason: 'manual' });
    expect(st.lastOptimization.beforeMB - st.lastOptimization.afterMB).toBeGreaterThan(150);
  }
  // o resumo soma o que cada uma liberou
  const total = await win.evaluate(() => document.querySelector('#optimize-all-status').textContent);
  const freed = [];
  for (const id of [a.id, b.id]) {
    const st = await statusOf(win, id);
    freed.push(st.lastOptimization.beforeMB - st.lastOptimization.afterMB);
  }
  const sum = freed[0] + freed[1];
  if (sum < 1024) expect(total).toBe(`Liberou ${sum} MB em 2 contas`);

  // conta desligada não entra; sem contas ligadas o botão fica desabilitado
  await win.evaluate((id) => window.deck.updateAccount({ id, running: false }), a.id);
  await win.evaluate((id) => window.deck.updateAccount({ id, running: false }), b.id);
  await expect(btn).toBeDisabled();
  await app.close();
});

// ------------------------------------------------------------------------------------------- 8. diálogo

test('diálogo: limite inválido mostra erro e não salva; vazio = sem limite; conta nova herda o padrão', async () => {
  test.setTimeout(90_000);
  const { app, win } = await launch();
  const acc = await addAccount(win, 'DG');
  await waitOk(win, 1);
  expect(acc.memLimitMB).toBeNull();

  const mem = win.locator('#account-mem');
  const err = win.locator('#mem-error');
  const dlg = win.locator('#dlg-account');
  await win.click(`[data-key="${acc.id}:more"]`);
  await win.click(`[data-key="${acc.id}:edit"]`);
  await expect(dlg).toHaveAttribute('open', '');
  await expect(mem).toHaveValue('');
  await expect(err).toBeHidden();

  for (const bad of ['100', '99999', 'abc', '255', '16385', '512.5']) {
    await mem.fill(bad);
    await expect(err, `valor "${bad}"`).toBeVisible();
    await expect(err).not.toHaveText('');
    await expect(mem).toHaveAttribute('aria-invalid', 'true');
    await win.click('#account-submit');
    await expect(dlg).toHaveAttribute('open', ''); // não fechou
    expect((await cfgOf(win)).accounts[0].memLimitMB, `valor "${bad}" não pode salvar`).toBeNull();
  }
  await mem.fill('100');
  await expect(err).toHaveText(/256 e 16384/);
  await mem.fill('abc');
  await expect(err).toHaveText(/número inteiro/);

  // válido: salva
  await mem.fill('1024');
  await expect(err).toBeHidden();
  await win.click('#account-submit');
  await expect(dlg).not.toHaveAttribute('open', '');
  await expect.poll(async () => (await cfgOf(win)).accounts[0].memLimitMB).toBe(1024);
  await expect.poll(async () => (await lastMetrics(win))?.accounts?.[acc.id]?.limitMB, { timeout: 10_000 }).toBe(1024);

  // vazio: sem limite
  await win.click(`[data-key="${acc.id}:more"]`);
  await win.click(`[data-key="${acc.id}:edit"]`);
  await expect(mem).toHaveValue('1024');
  await mem.fill('');
  await expect(err).toBeHidden();
  await win.click('#account-submit');
  await expect(dlg).not.toHaveAttribute('open', '');
  await expect.poll(async () => (await cfgOf(win)).accounts[0].memLimitMB).toBeNull();

  // a validação também está no main (IPC)
  await expect(win.evaluate((id) => window.deck.updateAccount({ id, memLimitMB: 100 }), acc.id)).rejects.toThrow(/limite/);
  await expect(win.evaluate(() => window.deck.updateSettings({ defaultMemLimitMB: 99999 }))).rejects.toThrow(/limite/);
  await expect(win.evaluate((id) => window.deck.updateAccount({ id, memLimitMB: 'abc' }), acc.id)).rejects.toThrow(/limite/);
  expect((await cfgOf(win)).accounts[0].memLimitMB).toBeNull();

  // padrão do deck: conta nova (pelo diálogo e pela API) herda 768
  await win.evaluate(() => window.deck.updateSettings({ defaultMemLimitMB: 768 }));
  expect((await cfgOf(win)).defaultMemLimitMB).toBe(768);
  await win.click('#btn-add');
  await expect(dlg).toHaveAttribute('open', '');
  await expect(mem).toHaveValue('768');
  await win.fill('#form-account input[name="name"]', 'Nova');
  await win.fill('#form-account input[name="url"]', gameUrl('DN'));
  await win.click('#account-submit');
  await expect(dlg).not.toHaveAttribute('open', '');
  await expect.poll(async () => (await cfgOf(win)).accounts.find((a) => a.name === 'Nova')?.memLimitMB).toBe(768);
  const api = await addAccount(win, 'DA');
  expect(api.memLimitMB).toBe(768);
  // diálogo de conta nova com limite diferente do padrão
  await win.click('#btn-add');
  await mem.fill('2048');
  await win.fill('#form-account input[name="name"]', 'Outra');
  await win.fill('#form-account input[name="url"]', gameUrl('DO'));
  await win.click('#account-submit');
  await expect(dlg).not.toHaveAttribute('open', '');
  await expect.poll(async () => (await cfgOf(win)).accounts.find((a) => a.name === 'Outra')?.memLimitMB).toBe(2048);
  // a conta antiga não mudou
  expect((await cfgOf(win)).accounts.find((a) => a.id === acc.id).memLimitMB).toBeNull();
  await app.close();
});

// ------------------------------------------------------------------------------------------- 9. compatibilidade

test('compatibilidade: config.json da rodada 1 (sem groups/audioMode/memLimitMB) abre, contas aparecem e ligam', async () => {
  test.setTimeout(90_000);
  const userData = tmpDir();
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  const r1 = {
    version: 1,
    layout: 'grid',
    gridColumns: 0,
    focusedId: ids[1],
    startWithWindows: false,
    window: { width: 1200, height: 760, maximized: false },
    accounts: [
      { id: ids[0], name: 'Antiga 1', url: gameUrl('C1'), running: true, muted: false, zoom: 1, color: 'red' },
      { id: ids[1], name: 'Antiga 2', url: gameUrl('C2'), running: true, muted: true, zoom: 1, color: 'blue' },
      { id: ids[2], name: 'Desligada', url: gameUrl('C3'), running: false, muted: false, zoom: 1, color: 'green' },
    ],
  };
  fs.writeFileSync(path.join(userData, 'config.json'), JSON.stringify(r1, null, 2));
  const { app, win } = await launch(userData);
  await waitOk(win, 2, 40_000);
  const cfg = await cfgOf(win);
  expect(cfg.accounts.map((a) => [a.id, a.name, a.url, a.running, a.muted, a.color])).toEqual(
    r1.accounts.map((a) => [a.id, a.name, a.url, a.running, a.muted, a.color]),
  );
  for (const a of cfg.accounts) {
    expect(a.memLimitMB).toBeNull();
    expect(a.groupId).toBeNull();
    expect(a.fit).toBe(true);
  }
  expect(cfg.groups).toEqual([]);
  expect(cfg.audioMode).toBe('focused');
  expect(cfg.defaultMemLimitMB).toBeNull();
  expect(cfg.viewGroupId).toBeNull();
  expect(cfg.focusedId).toBe(ids[1]);
  const st = await getState(win);
  expect(Object.keys(st.status).sort()).toEqual([ids[0], ids[1]].sort()); // a desligada continua desligada
  await expect(win.locator('#stage .cell')).toHaveCount(2);
  await expect(win.locator('#groups li.account')).toHaveCount(3);
  // as contas antigas já entram na medição
  await expect
    .poll(async () => Object.keys((await lastMetrics(win))?.accounts ?? {}).sort(), { timeout: 10_000 })
    .toEqual([ids[0], ids[1]].sort());
  // e o arquivo regravado continua legível com os campos novos
  await win.evaluate((id) => window.deck.updateAccount({ id, memLimitMB: 512 }), ids[0]);
  const saved = JSON.parse(fs.readFileSync(path.join(userData, 'config.json'), 'utf8'));
  expect(saved.accounts[0].memLimitMB).toBe(512);
  expect(saved.accounts).toHaveLength(3);
  await app.close();
});
