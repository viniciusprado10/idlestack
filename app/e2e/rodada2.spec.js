// Rodada 2 da fase 1: grupos, reordenação, edição, zoom, som, atalhos, foco por clique, menu de contexto.
// Electron real + "jogo" falso servido em 127.0.0.1 (nunca jogos ou contas reais).
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fitZoom } from '../src/shared/layout.js';

const appDir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let server;
let base;

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const headers = { 'content-type': 'text/html; charset=utf-8' };
    if (!/acct=/.test(req.headers.cookie || '')) {
      headers['set-cookie'] = `acct=${crypto.randomUUID()}; Path=/; HttpOnly; SameSite=Lax`;
    }
    res.writeHead(200, headers);
    // página do "jogo": um link grande no canto (para o menu de contexto com link)
    res.end(
      '<!doctype html><title>Jogo falso</title><body style="margin:0">' +
        '<a id="lnk" href="/outra-pagina" style="display:block;width:200px;height:120px;background:#345">link</a>' +
        '<h1>Jogo idle de teste</h1></body>',
    );
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}/`;
});

test.afterAll(() => server?.close());

/** URL distinta por conta (para achar o webContents de cada uma pelo endereço). */
const gameUrl = (name) => `${base}jogo/${name}`;

async function launch(userData = fs.mkdtempSync(path.join(os.tmpdir(), 'meu-deck-e2e-r2-'))) {
  const app = await electron.launch({
    args: ['.'],
    cwd: appDir,
    env: e2eEnv(userData),
  });
  const win = await app.firstWindow();
  await win.waitForFunction(() => typeof window.deck?.getState === 'function');
  return { app, win, userData };
}

const getState = (win) => win.evaluate(() => window.deck.getState());
const cfgOf = async (win) => (await getState(win)).config;

const okCount = (win) =>
  win.evaluate(() => window.deck.getState().then((s) => Object.values(s.status).filter((x) => x.status === 'ok').length));

async function addAccounts(win, names, groupId) {
  const out = [];
  for (const n of names) {
    out.push(
      await win.evaluate(([name, url, g]) => window.deck.addAccount(name, url, g), [n, gameUrl(n), groupId]),
    );
  }
  return out;
}

async function waitOk(win, n) {
  await expect.poll(() => okCount(win), { timeout: 30_000 }).toBe(n);
}

/**
 * Espera as contas carregarem e assentarem, e então fixa o foco numa conta conhecida.
 * (Ao carregar, as views recebem 'focus' sozinhas e o main trata isso como clique — ver o teste de regressão
 * "foco não muda sozinho"; aqui só neutralizamos esse efeito para testar os outros recursos.)
 */
async function settleAndFocus(win, n, id) {
  await waitOk(win, n);
  await win.waitForTimeout(1_000);
  await win.evaluate((x) => window.deck.focusAccount(x), id);
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(id);
}

/** Estado das views no main: url, visível, mudo, zoom, devtools. */
const viewsInfo = (app) =>
  app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].contentView.children.map((v) => ({
      url: v.webContents.getURL(),
      visible: v.getVisible(),
      muted: v.webContents.isAudioMuted(),
      zoom: v.webContents.getZoomFactor(),
      bounds: v.getBounds(),
    })),
  );

const byUrl = (views, url) => views.find((v) => v.url === url);

/** Executa fn(wc, arg) no main com o webContents da conta cujo endereço é `url`. */
function onAccount(app, url, fnSrc, arg) {
  return app.evaluate(
    async ({ webContents }, [u, src, a]) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === u);
      if (!wc) throw new Error(`webContents não encontrado: ${u}`);
      // eslint-disable-next-line no-new-func
      const fn = new Function('wc', 'arg', `return (${src})(wc, arg);`);
      return fn(wc, a);
    },
    [url, fnSrc, arg],
  );
}

/** Tecla enviada diretamente ao webContents (keyDown + keyUp), como se o foco estivesse lá. */
function sendKey(app, url, keyCode, modifiers = []) {
  return onAccount(
    app,
    url,
    `async (wc, { keyCode, modifiers }) => {
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await new Promise((r) => setTimeout(r, 150));
      return true;
    }`,
    { keyCode, modifiers },
  );
}

function sendKeyToUi(app, keyCode, modifiers = []) {
  return app.evaluate(
    async ({ BrowserWindow }, [keyCode, modifiers]) => {
      const wc = BrowserWindow.getAllWindows()[0].webContents;
      wc.sendInputEvent({ type: 'keyDown', keyCode, modifiers });
      wc.sendInputEvent({ type: 'keyUp', keyCode, modifiers });
      await new Promise((r) => setTimeout(r, 300));
      return true;
    },
    [keyCode, modifiers],
  );
}

const sidebarOrder = (win) => win.$$eval('#groups li.account', (els) => els.map((e) => e.dataset.id));
const gridOrder = (win) => win.$$eval('#stage .cell', (els) => els.map((e) => e.dataset.id));

// ------------------------------------------------------------------------------------------- 1. grupos

test('grupos (UI): criar, renomear, recolher, filtrar a grade e remover', async () => {
  const { app, win } = await launch();

  // criar pela UI: botão "+ Grupo" → diálogo → Criar
  for (const name of ['Principais', 'Alts']) {
    await win.click('#btn-add-group');
    await win.fill('#form-group input[name="name"]', name);
    await win.click('#group-submit');
    await expect(win.locator('#dlg-group')).not.toHaveAttribute('open', '');
  }
  let cfg = await cfgOf(win);
  expect(cfg.groups.map((g) => g.name)).toEqual(['Principais', 'Alts']);
  const [g1, g2] = cfg.groups;

  // contas: A e B no grupo 1 (accounts:add com groupId), C no grupo 2, D sem grupo
  const [a, b] = await addAccounts(win, ['A', 'B'], g1.id);
  const [c] = await addAccounts(win, ['C'], g2.id);
  const [d] = await addAccounts(win, ['D']);
  expect([a.groupId, b.groupId, c.groupId, d.groupId]).toEqual([g1.id, g1.id, g2.id, null]);
  await waitOk(win, 4);

  // renomear pela UI
  await win.click(`[data-key="g:${g1.id}:more"]`);
  await win.click(`[data-key="g:${g1.id}:rename"]`);
  await expect(win.locator('#group-title')).toHaveText('Renomear grupo');
  await win.fill('#form-group input[name="name"]', 'Mains');
  await win.click('#group-submit');
  await expect(win.locator(`[data-key="g:${g1.id}:title"] .label`)).toHaveText('Mains');
  expect((await cfgOf(win)).groups[0].name).toBe('Mains');

  // recolher pela UI (persistido no grupo) e expandir de novo
  await win.click(`[data-key="g:${g1.id}:toggle"]`);
  await expect.poll(async () => (await cfgOf(win)).groups[0].collapsed).toBe(true);
  await expect(win.locator(`#list-${g1.id}`)).toBeHidden();
  await win.click(`[data-key="g:${g1.id}:toggle"]`);
  await expect.poll(async () => (await cfgOf(win)).groups[0].collapsed).toBe(false);
  await expect(win.locator(`#list-${g1.id}`)).toBeVisible();

  // filtrar a grade: clicar no título do grupo 1
  await win.click(`[data-key="g:${g1.id}:title"]`);
  await expect.poll(async () => (await cfgOf(win)).viewGroupId).toBe(g1.id);
  await expect.poll(() => gridOrder(win)).toEqual([a.id, b.id]);
  await expect
    .poll(async () => {
      const v = await viewsInfo(app);
      return ['A', 'B', 'C', 'D'].map((n) => byUrl(v, gameUrl(n))?.visible);
    })
    .toEqual([true, true, false, false]);
  await expect(win.locator('#btn-view-all')).toHaveAttribute('aria-pressed', 'false');

  // views visíveis ficam exatamente sobre as células do grupo filtrado
  await win.waitForTimeout(300);
  const cells = await win.$$eval('.view-host', (hs) =>
    hs.map((h) => {
      const r = h.getBoundingClientRect();
      return { id: h.dataset.accountId, x: Math.round(r.left), y: Math.round(r.top), width: Math.round(r.width) };
    }),
  );
  const views = await viewsInfo(app);
  for (const [acc, name] of [[a, 'A'], [b, 'B']]) {
    const cell = cells.find((x) => x.id === acc.id);
    const v = byUrl(views, gameUrl(name));
    expect(Math.abs(v.bounds.x - cell.x)).toBeLessThanOrEqual(1);
    expect(Math.abs(v.bounds.y - cell.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(v.bounds.width - cell.width)).toBeLessThanOrEqual(1);
  }

  // trocar o filtro para o grupo 2
  await win.click(`[data-key="g:${g2.id}:title"]`);
  await expect.poll(() => gridOrder(win)).toEqual([c.id]);
  await expect
    .poll(async () => {
      const v = await viewsInfo(app);
      return ['A', 'B', 'C', 'D'].map((n) => byUrl(v, gameUrl(n))?.visible);
    })
    .toEqual([false, false, true, false]);

  // remover o grupo 2 (o filtrado) pela UI: confirmação → contas vão para "Sem grupo", filtro volta a "todas"
  await win.click(`[data-key="g:${g2.id}:more"]`);
  await win.click(`[data-key="g:${g2.id}:remove"]`);
  await expect(win.locator('#dlg-confirm')).toHaveAttribute('open', '');
  await win.click('#confirm-ok');
  await expect.poll(async () => (await cfgOf(win)).groups.map((g) => g.id)).toEqual([g1.id]);
  cfg = await cfgOf(win);
  expect(cfg.viewGroupId).toBeNull();
  expect(cfg.accounts.find((x) => x.id === c.id).groupId).toBeNull();
  expect(cfg.accounts.find((x) => x.id === a.id).groupId).toBe(g1.id);
  await expect(win.locator('#btn-view-all')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await gridOrder(win)).length).toBe(4);
  await expect
    .poll(async () => (await viewsInfo(app)).every((v) => v.visible))
    .toBe(true);
  // C aparece na seção "Sem grupo" (a última)
  const looseIds = await win.$$eval('#list-loose li.account', (els) => els.map((e) => e.dataset.id));
  expect(looseIds.sort()).toEqual([c.id, d.id].sort());

  // "Todas" pela UI depois de filtrar pelo grupo restante
  await win.click(`[data-key="g:${g1.id}:title"]`);
  await expect.poll(() => gridOrder(win)).toEqual([a.id, b.id]);
  await win.click('#btn-view-all');
  await expect.poll(async () => (await gridOrder(win)).length).toBe(4);

  await app.close();
});

// ------------------------------------------------------------------------------------------- 2. reordenar

test('reordenar: moveAccount muda a ordem na sidebar e na grade e persiste após reiniciar', async () => {
  let { app, win, userData } = await launch();
  const accs = await addAccounts(win, ['A', 'B', 'C']);
  const [a, b, c] = accs.map((x) => x.id);
  await expect.poll(() => sidebarOrder(win)).toEqual([a, b, c]);

  await win.evaluate((id) => window.deck.moveAccount(id, 0), c); // C para o início
  await expect.poll(() => sidebarOrder(win)).toEqual([c, a, b]);
  await expect.poll(() => gridOrder(win)).toEqual([c, a, b]);
  await win.evaluate((id) => window.deck.moveAccount(id, 2), c); // e para o fim
  await win.evaluate((id) => window.deck.moveAccount(id, 0), b); // B, A, C
  await expect.poll(() => sidebarOrder(win)).toEqual([b, a, c]);
  await expect.poll(() => gridOrder(win)).toEqual([b, a, c]);

  // posição inválida é recusada sem mexer na ordem
  const err = await win.evaluate((id) => window.deck.moveAccount(id, 3).then(() => 'ok', (e) => e.message), a);
  expect(err).not.toBe('ok');
  expect((await cfgOf(win)).accounts.map((x) => x.id)).toEqual([b, a, c]);

  await app.close();
  ({ app, win } = await launch(userData));
  expect((await cfgOf(win)).accounts.map((x) => x.id)).toEqual([b, a, c]);
  await expect.poll(() => sidebarOrder(win)).toEqual([b, a, c]);
  await expect.poll(() => gridOrder(win)).toEqual([b, a, c]);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 3. editar conta

test('editar conta pela UI (nome, cor, grupo, URL) e persistência após reiniciar', async () => {
  let { app, win, userData } = await launch();
  const g = await win.evaluate(() => window.deck.addGroup('Grupo X'));
  const [acc] = await addAccounts(win, ['Antiga']);
  await waitOk(win, 1);
  expect(acc.color).not.toBe('teal');

  await win.click(`[data-key="${acc.id}:more"]`);
  await win.click(`[data-key="${acc.id}:edit"]`);
  await expect(win.locator('#account-title')).toHaveText('Editar conta');
  await expect(win.locator('#form-account input[name="name"]')).toHaveValue('Antiga');
  await expect(win.locator('#form-account input[name="url"]')).toHaveValue(gameUrl('Antiga'));
  // diálogo aberto esconde as views
  await expect.poll(async () => (await viewsInfo(app)).filter((v) => v.visible).length).toBe(0);

  const newUrl = gameUrl('Nova');
  await win.fill('#form-account input[name="name"]', 'Nova');
  await win.fill('#form-account input[name="url"]', newUrl);
  await win.check('#color-swatches input[value="teal"]');
  await win.selectOption('#account-group', g.id);
  await win.click('#account-submit');
  await expect(win.locator('#dlg-account')).not.toHaveAttribute('open', '');

  await expect
    .poll(async () => {
      const x = (await cfgOf(win)).accounts[0];
      return [x.name, x.url, x.color, x.groupId];
    })
    .toEqual(['Nova', newUrl, 'teal', g.id]);
  // a URL nova vale na hora (a view navega para ela)
  await expect.poll(async () => (await viewsInfo(app)).map((v) => v.url)).toEqual([newUrl]);
  await expect(win.locator(`#list-${g.id} li.account[data-id="${acc.id}"] .label`)).toHaveText('Nova');
  await expect(win.locator(`#stage .cell[data-id="${acc.id}"] .dot`)).toHaveClass(/c-teal/);

  await app.close();
  ({ app, win } = await launch(userData));
  const x = (await cfgOf(win)).accounts[0];
  expect([x.id, x.name, x.url, x.color, x.groupId]).toEqual([acc.id, 'Nova', newUrl, 'teal', g.id]);
  await expect.poll(async () => (await viewsInfo(app)).map((v) => v.url), { timeout: 20_000 }).toEqual([newUrl]);
  await app.close();
});

test('editar conta pela UI: URL inválida mostra erro e não altera nada; nome com HTML vira texto (S22)', async () => {
  const { app, win } = await launch();
  const [acc] = await addAccounts(win, ['A']);
  await win.click(`[data-key="${acc.id}:more"]`);
  await win.click(`[data-key="${acc.id}:edit"]`);
  await win.fill('#form-account input[name="url"]', 'file:///C:/Windows/win.ini');
  // o input type=url aceita file:, então o envio chega ao main, que recusa
  await win.click('#account-submit');
  await expect(win.locator('#account-error')).toBeVisible();
  expect((await cfgOf(win)).accounts[0].url).toBe(gameUrl('A'));
  await win.click('#dlg-account .js-cancel');

  await win.click(`[data-key="${acc.id}:more"]`);
  await win.click(`[data-key="${acc.id}:edit"]`);
  await win.fill('#form-account input[name="name"]', '<img src=x id=pwn>');
  await win.click('#account-submit');
  await expect(win.locator(`li.account[data-id="${acc.id}"] .label`)).toHaveText('<img src=x id=pwn>');
  expect(await win.locator('#pwn').count()).toBe(0);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 4. zoom

test('zoom: fit desligado + zoom 0.5 → fator 0.5; fit ligado → fitZoom(largura da célula)', async () => {
  const { app, win } = await launch();
  const [a, b] = await addAccounts(win, ['A', 'B']);
  await waitOk(win, 2);
  await win.waitForTimeout(300);

  const cellWidth = async (id) =>
    win.$eval(`.view-host[data-account-id="${id}"]`, (h) => Math.round(h.getBoundingClientRect().width));

  // padrão: fit ligado
  const wb = await cellWidth(b.id);
  await expect.poll(async () => byUrl(await viewsInfo(app), gameUrl('B')).zoom).toBeCloseTo(fitZoom(wb), 5);

  await win.evaluate((id) => window.deck.updateAccount({ id, fit: false, zoom: 0.5 }), a.id);
  await expect.poll(async () => byUrl(await viewsInfo(app), gameUrl('A')).zoom).toBeCloseTo(0.5, 5);
  // a outra conta (mesmo host, outra partição) não é afetada
  expect(byUrl(await viewsInfo(app), gameUrl('B')).zoom).toBeCloseTo(fitZoom(wb), 5);
  await expect(win.locator(`.cell[data-id="${a.id}"] .zoom-val`)).toHaveText('50%');

  // o zoom manual sobrevive a um recarregamento
  await win.evaluate((id) => window.deck.reloadAccount(id), a.id);
  await win.waitForTimeout(800);
  await waitOk(win, 2);
  expect(byUrl(await viewsInfo(app), gameUrl('A')).zoom).toBeCloseTo(0.5, 5);

  // botão "+" do cabeçalho: 0.5 → 0.6
  await win.click(`.cell[data-id="${a.id}"] .zoom-in`);
  await expect.poll(async () => byUrl(await viewsInfo(app), gameUrl('A')).zoom).toBeCloseTo(0.6, 5);

  // botão "Ajustar": liga o fit → zoom pela largura
  await win.click(`.cell[data-id="${a.id}"] .fit`);
  await expect.poll(async () => (await cfgOf(win)).accounts[0].fit).toBe(true);
  const wa = await cellWidth(a.id);
  await expect.poll(async () => byUrl(await viewsInfo(app), gameUrl('A')).zoom).toBeCloseTo(fitZoom(wa), 5);
  await expect(win.locator(`.cell[data-id="${a.id}"] .zoom-val`)).toHaveText('auto');

  // com fit, mudar a largura da célula (janela mais estreita) recalcula o zoom
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(900, 700));
  await expect.poll(() => cellWidth(a.id)).not.toBe(wa);
  await win.waitForTimeout(400);
  const wa1 = await cellWidth(a.id);
  await expect.poll(async () => byUrl(await viewsInfo(app), gameUrl('A')).zoom).toBeCloseTo(fitZoom(wa1), 5);
  // e a conta com zoom manual não muda com a largura
  await win.evaluate((id) => window.deck.updateAccount({ id, fit: false, zoom: 0.75 }), b.id);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1200, 800));
  await win.waitForTimeout(600);
  expect(byUrl(await viewsInfo(app), gameUrl('B')).zoom).toBeCloseTo(0.75, 5);

  await app.close();
});

// ------------------------------------------------------------------------------------------- 5. som

test('som: audioMode focused / all / none, mudo manual e troca de foco', async () => {
  const { app, win } = await launch();
  const [a, b, c] = await addAccounts(win, ['A', 'B', 'C']);
  await settleAndFocus(win, 3, a.id);
  const muted = async () => {
    const v = await viewsInfo(app);
    return ['A', 'B', 'C'].map((n) => byUrl(v, gameUrl(n)).muted);
  };

  let cfg = await cfgOf(win);
  expect(cfg.audioMode).toBe('focused');
  await expect.poll(muted).toEqual([false, true, true]);

  // trocar o foco reaplica
  await win.evaluate((id) => window.deck.focusAccount(id), b.id);
  await expect.poll(muted).toEqual([true, false, true]);

  // 'all' pelo seletor da barra
  await win.selectOption('#audio-mode', 'all');
  await expect.poll(async () => (await cfgOf(win)).audioMode).toBe('all');
  await expect.poll(muted).toEqual([false, false, false]);

  // mudo manual vale mesmo em 'all' (botão da célula)
  await win.click(`.cell[data-id="${c.id}"] .mute`);
  await expect.poll(muted).toEqual([false, false, true]);
  expect((await cfgOf(win)).accounts[2].muted).toBe(true);

  // 'none'
  await win.evaluate(() => window.deck.updateSettings({ audioMode: 'none' }));
  await expect.poll(muted).toEqual([true, true, true]);
  await expect(win.locator('#audio-mode')).toHaveValue('none');

  // volta a 'focused' e foca a C, que está com mudo manual: ninguém toca
  await win.evaluate(() => window.deck.updateSettings({ audioMode: 'focused' }));
  await win.evaluate((id) => window.deck.focusAccount(id), c.id);
  await expect.poll(muted).toEqual([true, true, true]);
  // tira o mudo manual da C
  await win.evaluate((id) => window.deck.updateAccount({ id, muted: false }), c.id);
  await expect.poll(muted).toEqual([true, true, false]);

  // valor inválido é recusado
  const err = await win.evaluate(() => window.deck.updateSettings({ audioMode: 'alto' }).then(() => 'ok', (e) => e.message));
  expect(err).not.toBe('ok');
  cfg = await cfgOf(win);
  expect(cfg.audioMode).toBe('focused');
  await app.close();
});

// ------------------------------------------------------------------------------------------- 6. atalhos

test('atalhos com o foco dentro de uma conta: Ctrl+2, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+N, F5', async () => {
  const { app, win } = await launch();
  const [a, b, c] = await addAccounts(win, ['A', 'B', 'C']);
  await settleAndFocus(win, 3, a.id);

  // Ctrl+2 dentro da conta A → foca a 2ª conta (B)
  await sendKey(app, gameUrl('A'), '2', ['control']);
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(b.id);

  // Ctrl+Tab dentro da conta B → próxima (C); de novo → dá a volta (A)
  await sendKey(app, gameUrl('B'), 'Tab', ['control']);
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(c.id);
  await sendKey(app, gameUrl('C'), 'Tab', ['control']);
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(a.id);
  // Ctrl+Shift+Tab → anterior (dá a volta para C)
  await sendKey(app, gameUrl('A'), 'Tab', ['control', 'shift']);
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(c.id);

  // Ctrl+9 sem 9ª conta: nada muda
  await sendKey(app, gameUrl('C'), '9', ['control']);
  await win.waitForTimeout(200);
  expect((await cfgOf(win)).focusedId).toBe(c.id);

  // Ctrl+N dentro do jogo → diálogo "Nova conta" na UI
  await sendKey(app, gameUrl('C'), 'N', ['control']);
  await expect(win.locator('#dlg-account')).toHaveAttribute('open', '');
  await expect(win.locator('#account-title')).toHaveText('Nova conta');
  await win.click('#dlg-account .js-cancel');
  await expect(win.locator('#dlg-account')).not.toHaveAttribute('open', '');

  // F5 dentro da conta B → recarrega a conta EM FOCO (C)
  await win.evaluate((id) => window.deck.focusAccount(id), b.id);
  await app.evaluate(({ webContents }, urls) => {
    globalThis.__loads = [];
    for (const u of urls) {
      const wc = webContents.getAllWebContents().find((w) => w.getURL() === u);
      wc.once('did-start-loading', () => globalThis.__loads.push(u));
    }
  }, [gameUrl('A'), gameUrl('B'), gameUrl('C')]);
  await sendKey(app, gameUrl('B'), 'F5');
  await expect.poll(() => app.evaluate(() => globalThis.__loads)).toEqual([gameUrl('B')]);

  // Ctrl+R na UI recarrega a conta em foco, não a UI
  await win.evaluate(() => {
    window.__marcador = 42;
  });
  await app.evaluate(({ webContents }, u) => {
    globalThis.__loads = [];
    const wc = webContents.getAllWebContents().find((w) => w.getURL() === u);
    wc.once('did-start-loading', () => globalThis.__loads.push(u));
  }, gameUrl('B'));
  await sendKeyToUi(app, 'R', ['control']);
  await expect.poll(() => app.evaluate(() => globalThis.__loads)).toEqual([gameUrl('B')]);
  expect(await win.evaluate(() => window.__marcador)).toBe(42);

  await app.close();
});

test('atalhos: Ctrl+Shift+I não abre devtools (nem na UI nem na conta); F12 também não', async () => {
  const { app, win } = await launch();
  await addAccounts(win, ['A']);
  await waitOk(win, 1);
  await sendKeyToUi(app, 'I', ['control', 'shift']);
  await sendKey(app, gameUrl('A'), 'I', ['control', 'shift']);
  await sendKeyToUi(app, 'F12');
  await sendKey(app, gameUrl('A'), 'F12');
  await win.waitForTimeout(800);
  const opened = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((wc) => ({ url: wc.getURL(), dev: wc.isDevToolsOpened() })),
  );
  expect(opened.filter((x) => x.dev)).toEqual([]);
  expect(opened.some((x) => x.url.startsWith('devtools://'))).toBe(false);
  await app.close();
});

test('atalhos: Ctrl+1…9 respeitam o filtro de grupo (N-ésima conta visível)', async () => {
  const { app, win } = await launch();
  const g = await win.evaluate(() => window.deck.addGroup('G'));
  const [a] = await addAccounts(win, ['A']);
  const [b, c] = await addAccounts(win, ['B', 'C'], g.id);
  await waitOk(win, 3);
  await win.evaluate((id) => window.deck.setViewGroup(id), g.id);
  // ao filtrar, o foco vai para uma conta visível
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(b.id);
  await sendKey(app, gameUrl('B'), '2', ['control']);
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(c.id);
  await sendKey(app, gameUrl('C'), '1', ['control']);
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(b.id);
  expect(a.id).not.toBe(b.id);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 7. foco por clique

test('foco por clique: clicar numa conta atualiza focusedId (e o som acompanha); o evento focus sozinho não', async () => {
  const { app, win } = await launch();
  const [a, b] = await addAccounts(win, ['A', 'B']);
  await waitOk(win, 2);
  await win.waitForTimeout(1_000);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  // Decisão do mestre (correção do bug 1): o foco muda por CLIQUE do mouse (input-event mouseDown),
  // não pelo evento 'focus' — este o Chromium dispara sozinho quando uma conta carrega.
  const click = (name) =>
    onAccount(
      app,
      gameUrl(name),
      `async (wc) => {
        wc.sendInputEvent({ type: 'mouseDown', x: 300, y: 200, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: 300, y: 200, button: 'left', clickCount: 1 });
        await new Promise((r) => setTimeout(r, 100));
      }`,
    );
  await click('A');
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(a.id);
  await click('B');
  await expect.poll(async () => (await cfgOf(win)).focusedId).toBe(b.id);
  await expect.poll(async () => byUrl(await viewsInfo(app), gameUrl('B')).muted).toBe(false);
  expect(byUrl(await viewsInfo(app), gameUrl('A')).muted).toBe(true);
  await expect(win.locator(`#stage .cell[data-id="${b.id}"]`)).toHaveClass(/focused/);

  // o evento 'focus' sozinho (sem clique) NÃO muda mais a conta em foco
  await onAccount(app, gameUrl('A'), '(wc) => { wc.focus(); return true; }');
  await win.waitForTimeout(500);
  expect((await cfgOf(win)).focusedId).toBe(b.id);
  await app.close();
});

// ------------------------------------------------------------------------------------------- 8. menu de contexto

test('menu de contexto: clique direito no jogo monta os itens; "Editar conta…" abre o diálogo de edição', async () => {
  const { app, win } = await launch();
  const [a] = await addAccounts(win, ['A']);
  await waitOk(win, 1);
  await win.waitForTimeout(800); // deixa a página pintar antes do clique direito

  // Intercepta Menu.buildFromTemplate (o mesmo objeto que o main.js usa) e troca o popup nativo por nada.
  await app.evaluate(({ Menu }) => {
    globalThis.__templates = [];
    const orig = Menu.buildFromTemplate.bind(Menu);
    Menu.buildFromTemplate = (tpl) => {
      globalThis.__templates.push(tpl);
      const m = orig(tpl);
      m.popup = () => {};
      return m;
    };
  });

  // clique direito de verdade sobre o link (canto superior esquerdo da página do jogo)
  await onAccount(
    app,
    gameUrl('A'),
    `async (wc) => {
      wc.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'right', clickCount: 1 });
      wc.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'right', clickCount: 1 });
      await new Promise((r) => setTimeout(r, 500));
    }`,
  );
  let n = await app.evaluate(() => globalThis.__templates.length);
  let via = 'clique direito (sendInputEvent)';
  if (n === 0) {
    // reserva: dispara o evento 'context-menu' do webContents com params equivalentes
    via = "evento 'context-menu' emitido";
    await onAccount(
      app,
      gameUrl('A'),
      `(wc, link) => { wc.emit('context-menu', { preventDefault() {} }, { x: 50, y: 50, linkURL: link, pageURL: wc.getURL() }); return true; }`,
      `${base}outra-pagina`,
    );
    n = await app.evaluate(() => globalThis.__templates.length);
  }
  test.info().annotations.push({ type: 'menu-de-contexto', description: via });
  expect(n).toBe(1);

  const labels = await app.evaluate(() => globalThis.__templates[0].map((i) => (i.type === 'separator' ? '---' : i.label)));
  expect(labels).toEqual([
    'Voltar',
    'Avançar',
    'Recarregar',
    '---',
    'Copiar endereço do link',
    'Copiar endereço da página',
    '---',
    'Otimizar memória', // rodada 3
    'Reiniciar conta (otimização completa)', // rodada 3
    '---',
    'Silenciar',
    'Rodar sempre normal (fora do Modo jogo)', // 1.3.0
    'Editar conta…',
    'Limpar dados desta conta…',
  ]);
  const enabled = await app.evaluate(() => globalThis.__templates[0].filter((i) => i.label).map((i) => [i.label, i.enabled !== false]));
  expect(Object.fromEntries(enabled)).toMatchObject({ Voltar: false, Avançar: false, Recarregar: true });

  // "Copiar endereço do link" → área de transferência
  await app.evaluate(({ clipboard }) => {
    clipboard.writeText('');
    globalThis.__templates[0].find((i) => i.label === 'Copiar endereço do link').click();
  });
  expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(`${base}outra-pagina`);

  // "Silenciar" → muted da conta
  await app.evaluate(() => globalThis.__templates[0].find((i) => i.label === 'Silenciar').click());
  await expect.poll(async () => (await cfgOf(win)).accounts[0].muted).toBe(true);

  // "Editar conta…" → command edit-account → diálogo de edição da conta A
  await win.evaluate(() => {
    window.__cmds = [];
    window.deck.onCommand((c) => window.__cmds.push(c));
  });
  await app.evaluate(() => globalThis.__templates[0].find((i) => i.label === 'Editar conta…').click());
  await expect.poll(() => win.evaluate(() => window.__cmds)).toEqual([{ type: 'edit-account', id: a.id }]);
  await expect(win.locator('#dlg-account')).toHaveAttribute('open', '');
  await expect(win.locator('#account-title')).toHaveText('Editar conta');
  await expect(win.locator('#form-account input[name="name"]')).toHaveValue('A');
  await win.click('#dlg-account .js-cancel');

  // depois de mutada, o menu mostra "Ativar som"
  await onAccount(
    app,
    gameUrl('A'),
    `(wc) => { wc.emit('context-menu', { preventDefault() {} }, { x: 300, y: 300, linkURL: '', pageURL: wc.getURL() }); return true; }`,
  );
  const labels2 = await app.evaluate(() => globalThis.__templates.at(-1).map((i) => (i.type === 'separator' ? '---' : i.label)));
  expect(labels2).toContain('Ativar som');
  expect(labels2).not.toContain('Copiar endereço do link'); // sem link sob o cursor

  await app.close();
});

// ------------------------------------------------------------------------------------------- 9. segurança

test('segurança: a página do jogo não alcança os canais novos', async () => {
  const { app, win } = await launch();
  const g = await win.evaluate(() => window.deck.addGroup('G'));
  await addAccounts(win, ['A']);
  await waitOk(win, 1);

  const seen = await onAccount(
    app,
    gameUrl('A'),
    `(wc) => wc.executeJavaScript(\`[
      typeof window.deck, typeof require, typeof process, typeof ipcRenderer,
      typeof window.electron, typeof globalThis.__electron_ipc, typeof window.chrome?.ipcRenderer
    ].join(',')\`)`,
  );
  expect(seen).toBe('undefined,undefined,undefined,undefined,undefined,undefined,undefined');

  // mesmo que o jogo conseguisse emitir IPC, o main recusa remetente que não é a UI (handler real)
  const res = await app.evaluate(async ({ ipcMain, webContents }, u) => {
    const handlers = ipcMain._invokeHandlers;
    if (!handlers || typeof handlers.get !== 'function') return 'sem-acesso-interno';
    const game = webContents.getAllWebContents().find((w) => w.getURL() === u);
    const out = {};
    for (const [ch, p] of [
      ['groups:add', { name: 'invasor' }],
      ['settings:update', { audioMode: 'all' }],
      ['layout:viewGroup', { groupId: null }],
      ['accounts:move', { id: '00000000-0000-4000-8000-000000000000', index: 0 }],
    ]) {
      // o Electron embrulha o handler: a resposta volta por _reply (ou pelo retorno, conforme a versão)
      let replied;
      const ev = { sender: game, senderFrame: game.mainFrame, _reply: (v) => (replied = v), _throw: (e) => (replied = { thrown: String(e) }) };
      const ret = await handlers.get(ch)(ev, p);
      out[ch] = replied !== undefined ? replied : ret;
    }
    return out;
  }, gameUrl('A'));
  test.info().annotations.push({ type: 'ipc-remetente', description: JSON.stringify(res) });
  if (res !== 'sem-acesso-interno') {
    for (const r of Object.values(res)) expect(r).toEqual({ ok: false, error: 'remetente não autorizado' });
  }
  const cfg = await cfgOf(win);
  expect(cfg.groups.map((x) => x.name)).toEqual(['G']);
  expect(cfg.audioMode).toBe('focused');

  // payloads: settings:update ignora chaves fora da allowlist; accounts:update recusa URL não-http
  await win.evaluate(() =>
    window.deck.updateSettings({ audioMode: 'none', gridColumns: 7, accounts: [], groups: [], focusedId: null }), // (startWithWindows/closeBehavior entraram na allowlist na fase 2)
  );
  const after = await cfgOf(win);
  expect(after.audioMode).toBe('none');
  expect(after.gridColumns).toBe(0);
  expect(after.startWithWindows).toBe(false);
  expect(after.accounts).toHaveLength(1);
  expect(after.groups).toHaveLength(1);
  const id = after.accounts[0].id;
  const e1 = await win.evaluate((i) => window.deck.updateAccount({ id: i, url: 'file:///C:/' }).then(() => 'ok', (e) => e.message), id);
  expect(e1).not.toBe('ok');
  const e2 = await win.evaluate((i) => window.deck.updateAccount({ id: i, groupId: '11111111-1111-4111-8111-111111111111' }).then(() => 'ok', (e) => e.message), id);
  expect(e2).not.toBe('ok');
  const e3 = await win.evaluate((i) => window.deck.updateAccount({ id: i, zoom: 10 }).then(() => 'ok', (e) => e.message), id);
  expect(e3).not.toBe('ok');
  const e4 = await win.evaluate(() => window.deck.addGroup('   ').then(() => 'ok', (e) => e.message));
  expect(e4).not.toBe('ok');
  const e5 = await win.evaluate(() => window.deck.setViewGroup('11111111-1111-4111-8111-111111111111').then(() => 'ok', (e) => e.message));
  expect(e5).not.toBe('ok');
  expect(g.id).toBeTruthy();
  await app.close();
});

// ------------------------------------------------------------------------------------------- regressão: foco

test('foco não muda sozinho: a conta em foco salva continua em foco depois de reiniciar e as contas carregarem', async () => {
  let { app, win, userData } = await launch();
  const [, b] = await addAccounts(win, ['A', 'B', 'C']);
  await settleAndFocus(win, 3, b.id);
  await app.close();

  ({ app, win } = await launch(userData));
  expect((await cfgOf(win)).focusedId).toBe(b.id); // lido do disco
  // cenário real: a janela do app está em primeiro plano ao abrir
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.show();
    w.focus();
  });
  // as contas ligam a cada 1,5 s; espera todas carregarem e mais um pouco, sem nenhum clique
  const ids = (await cfgOf(win)).accounts.map((x) => x.id);
  const trace = [];
  for (let i = 0; i < 14; i++) {
    trace.push('ABC'[ids.indexOf((await cfgOf(win)).focusedId)] ?? '-');
    await win.waitForTimeout(500);
  }
  test.info().annotations.push({ type: 'focusedId a cada 0,5 s', description: trace.join(' ') });
  expect(await okCount(win)).toBe(3);
  expect(trace.join('')).toBe('B'.repeat(14));
  await app.close();
});

test('foco não muda sozinho: recarregar (ou religar) uma conta que não está em foco não rouba o foco', async () => {
  const { app, win } = await launch();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
  const [a, , c] = await addAccounts(win, ['A', 'B', 'C']);
  await settleAndFocus(win, 3, a.id);
  // botão ↻ da célula da conta C (também é o que a recuperação automática faz por baixo)
  await win.evaluate((id) => window.deck.reloadAccount(id), c.id);
  await win.waitForTimeout(1_500);
  const afterReload = (await cfgOf(win)).focusedId;
  await win.evaluate((id) => window.deck.focusAccount(id), a.id);
  await win.evaluate((id) => window.deck.updateAccount({ id, running: false }), c.id);
  await win.evaluate((id) => window.deck.updateAccount({ id, running: true }), c.id);
  await win.waitForTimeout(1_500);
  const afterRestart = (await cfgOf(win)).focusedId;
  const name = (id) => ({ [a.id]: 'A', [c.id]: 'C' })[id] ?? id;
  expect({ afterReload: name(afterReload), afterRestart: name(afterRestart) }).toEqual({ afterReload: 'A', afterRestart: 'A' });
  await app.close();
});
