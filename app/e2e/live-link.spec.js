// 1.3.1: live da Twitch/Kick clicada DENTRO do jogo vai para a janela Lives daquela conta (aba da plataforma, live
// selecionada, aviso) e passa a receber pontos em segundo plano, na partição da conta. Twitch/Kick FALSAS locais.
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

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    let body = null;
    if (p === '/jogo') body = '<!doctype html><title>jogo</title><body style="margin:0"><div style="width:100vw;height:100vh">jogo</div></body>';
    else if (/^\/(twitch|kick)\/[^/]+$/.test(p)) body = '<!doctype html><title>offline</title><body><p>Canal offline</p></body>';
    if (!body) {
      res.writeHead(404);
      res.end();
      return;
    }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(body);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.afterAll(() => server?.close());

test('link de live no jogo: entra nas Lives da conta e a janela abre na plataforma e na live', async () => {
  test.setTimeout(90_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-livelink-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData, { IDLEX_E2E_LIVES_SERVER: base }) });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    await win.evaluate((u) => window.deck.addAccount('Outra', u), `${base}/jogo`);
    const jogo = await win.evaluate((u) => window.deck.addAccount('Jogo', u), `${base}/jogo`);
    await expect.poll(() => win.evaluate((id) => window.deck.getState().then((s) => s.status[id]?.status), jogo.id), { timeout: 20_000 }).toBe('ok');

    const inGame = (js) =>
      app.evaluate(({ webContents, session }, [id, code]) => {
        const ses = session.fromPartition(`persist:acct-${id}`);
        const wc = webContents.getAllWebContents().find((w) => w.session === ses && w.getURL().endsWith('/jogo'));
        return wc.executeJavaScript(code, true);
      }, [jogo.id, js]);
    const realClick = () =>
      app.evaluate(({ webContents, session }, id) => {
        const ses = session.fromPartition(`persist:acct-${id}`);
        const wc = webContents.getAllWebContents().find((w) => w.session === ses && w.getURL().endsWith('/jogo'));
        wc.sendInputEvent({ type: 'mouseDown', x: 20, y: 20, button: 'left', clickCount: 1 });
        wc.sendInputEvent({ type: 'mouseUp', x: 20, y: 20, button: 'left', clickCount: 1 });
      }, jogo.id);
    const items = () => win.evaluate((id) => window.deck.getState().then((s) => s.config.accounts.find((a) => a.id === id)?.lives?.items ?? []), jogo.id);

    // sem clique real: nada acontece (anúncio não enfia live na lista)
    await inGame(`window.open('${base}/twitch/semclique'); 1`);
    await new Promise((r) => setTimeout(r, 500));
    expect(await items()).toEqual([]);

    // popup (target=_blank) com clique real → janela Lives na conta Jogo, aba Twitch, live selecionada
    const lwPromise = app.waitForEvent('window', { predicate: (p) => p.url().includes('lives.html') });
    await realClick();
    await inGame(`window.open('${base}/twitch/canaltw'); 1`);
    const lw = await lwPromise;
    await lw.waitForFunction(() => typeof window.lives?.getState === 'function');
    await expect(lw.locator('#lv-account')).toHaveValue(jogo.id);
    await expect(lw.locator('[data-platform="twitch"]')).toHaveClass(/active/);
    await expect(lw.locator('.lv-item.selected')).toContainText('canaltw');
    await expect(lw.locator('#lv-note')).toContainText('canaltw (Twitch) veio do jogo');
    expect(await items()).toEqual([{ platform: 'twitch', channel: 'canaltw', enabled: true, muted: true }]);
    // a live abre (ou é conferida) na partição da conta: pontos e login da Twitch desta conta
    await expect
      .poll(
        () =>
          app.evaluate(({ webContents, session }, id) => {
            const ses = session.fromPartition(`persist:acct-${id}`);
            return webContents.getAllWebContents().filter((w) => w.session === ses).map((w) => w.getURL());
          }, jogo.id),
        { timeout: 15_000 },
      )
      .toContain(`${base}/twitch/canaltw`);
    // o jogo continua no lugar
    expect(await inGame('location.pathname')).toBe('/jogo');

    // navegação do próprio jogo para a Kick, com a janela Lives já aberta: troca de aba e seleciona
    await lw.selectOption('#lv-account', { index: 0 });
    await realClick();
    await inGame(`location.href = '${base}/kick/canalkk'; 1`).catch(() => {});
    await expect(lw.locator('#lv-account')).toHaveValue(jogo.id);
    await expect(lw.locator('[data-platform="kick"]')).toHaveClass(/active/);
    await expect(lw.locator('.lv-item.selected')).toContainText('canalkk');
    expect(await inGame('location.pathname')).toBe('/jogo');
    expect((await items()).map((x) => x.channel)).toEqual(['canaltw', 'canalkk']);

    // o mesmo canal de novo: não duplica, só avisa
    await realClick();
    await inGame(`window.open('${base}/kick/canalkk'); 1`);
    await expect(lw.locator('#lv-note')).toContainText('já está');
    expect((await items()).length).toBe(2);
  } finally {
    await app.close();
  }
});
