// Janela "Lives" (1.2.0): Twitch e Kick FALSAS locais (nunca twitch.tv/kick.com), só em desenvolvimento.
// /twitch/<canal> e /kick/<canal>: "vivo…" = vídeo tocando (canvas → MediaStream, sem rede) com saldo de pontos e
// botão de entrar; qualquer outro = canal offline. Confere: validação, limite e Ordem e reserva, encerrada sai e a
// reserva entra, "Desligar tudo" só na aba, mesma partição da conta, barra (endereço, estado, pontos, login),
// "Abrir no navegador" com URL fixa, login na partição, copiar lista, migração do tipo antigo e "Pausar tudo".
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

const vivo = (platform) => `<!doctype html><title>vivo</title><body style="margin:0;background:#000">
<canvas width="64" height="36"></canvas><video autoplay muted playsinline width="320" height="180"></video>
${platform === 'twitch' ? '<span data-test-selector="copo-balance-string">1.234</span><button data-a-target="login-button">Entrar</button>' : '<span data-testid="channel-points-balance">2,5 mil</span><button data-testid="login-button">Entrar</button>'}
<script>
const c = document.querySelector('canvas'); const g = c.getContext('2d'); let n = 0;
setInterval(() => { g.fillStyle = n++ % 2 ? '#f00' : '#00f'; g.fillRect(0, 0, 64, 36); }, 100);
const v = document.querySelector('video'); v.srcObject = c.captureStream(10); v.play().catch(() => {});
</script></body>`;
// 1.3.7: canal no ar com o player parado (contador de espectadores existe) e canal offline reprisando um vídeo antigo
const PARADO = '<!doctype html><title>parado</title><body><span data-a-target="animated-channel-viewers-count">9</span><video width="320" height="180"></video></body>';
const MORTO = '<!doctype html><title>offline</title><body><p>Canal offline</p></body>';

test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    const p = new URL(req.url, 'http://x').pathname;
    const m = /^\/(twitch|kick)\/([^/]*)$/.exec(p);
    let body = null;
    if (p === '/jogo') body = '<!doctype html><title>jogo</title><body>jogo</body>';
    else if (m && m[2].startsWith('vivo')) body = vivo(m[1]);
    else if (m && m[2].startsWith('parado')) body = PARADO;
    else if (m && m[2].startsWith('reprise')) body = vivo(m[1]).replace('</body>', '<div class="channel-status-info--offline">offline</div></body>');
    else if (m) body = MORTO;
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

test('janela Lives: Twitch e Kick por conta de jogo, limite, reserva, barra, login, cópia, migração e pausa', async () => {
  test.setTimeout(120_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-lives2-'));
  const app = await electron.launch({
    args: ['.'],
    cwd: appDir,
    env: e2eEnv(userData, { IDLEX_E2E_LIVES_SERVER: base, IDLEX_E2E_KICK_SERVER: `${base}/kick` }),
  });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    const jogo = await win.evaluate((u) => window.deck.addAccount('Jogo', u), `${base}/jogo`);
    const jogo2 = await win.evaluate((u) => window.deck.addAccount('Jogo 2', u), `${base}/jogo`);
    // conta do tipo antigo (continua funcionando; os canais podem ser trazidos para uma conta de jogo)
    const antiga = await win.evaluate(() => window.deck.addLiveAccount('Antiga', ['morto']));

    const opened = () => app.evaluate(() => globalThis.__idlexLives.opened());
    const openUrls = async () => (await opened()).map((o) => o.url).sort();

    const lwPromise = app.waitForEvent('window', { predicate: (p) => p.url().includes('lives.html') });
    await win.click('#btn-lives');
    const lw = await lwPromise;
    await lw.waitForFunction(() => typeof window.lives?.getState === 'function');
    await expect(lw.locator('#lv-account')).toHaveValue(jogo.id);
    // a ponte da janela Lives não fala com os canais da UI principal (e vice-versa)
    expect(await lw.evaluate(() => typeof window.deck)).toBe('undefined');

    const add = async (text) => {
      await lw.fill('#lv-add-input', text);
      await lw.click('#lv-add button[type=submit]');
    };
    // inválido para a Twitch: recusado já na janela
    await add('a-b');
    await expect(lw.locator('#lv-add-error')).toContainText('Twitch');
    // e recusado no main mesmo chamando a ponte direto
    await expect(lw.evaluate((id) => window.lives.add(id, 'twitch', '../evil'), jogo.id)).rejects.toThrow();

    await add('morto1');
    await add('twitch.tv/vivo1');
    await add('kick.com/vivo-k'); // troca para a aba da Kick
    await expect(lw.locator('[data-platform=kick]')).toHaveClass(/active/);
    await expect(lw.locator('[data-count=twitch]')).toHaveText('2');
    await expect(lw.locator('[data-count=kick]')).toHaveText('1');

    // limite padrão 3: as três abrem; o canal offline é dado como encerrado e descarregado
    await expect.poll(openUrls, { timeout: 20_000 }).toEqual([`${base}/kick/vivo-k`, `${base}/twitch/vivo1`]);
    const snap = () => app.evaluate((_e, id) => globalThis.__idlexLives.snapshot().accounts[id], jogo.id);
    expect((await snap()).items['twitch:morto1'].state).toBe('encerrada');
    // 1.3.4: antes de dar como encerrada, recarrega uma vez; o registro da conta conta o que houve e por quê
    const liveEvents = (await win.evaluate((id) => window.deck.listEvents(id), jogo.id)).filter((e) => e.type === 'live').map((e) => e.detail);
    expect(liveEvents).toEqual(expect.arrayContaining([
      'twitch/morto1: aberta',
      'twitch/vivo1: ao vivo (vídeo andando)',
      expect.stringMatching(/^twitch\/morto1: vídeo sem andar há \d+ s \(sem vídeo na página\): recarregando a página$/),
      expect.stringMatching(/^twitch\/morto1: encerrada \(sem vídeo na página há \d+ s, mesmo depois de recarregar\)/),
    ]));
    // 1.3.5: contador 📺 configuradas/abertas/ao vivo na conta (só nas que têm lives) e o total no botão
    await expect(win.locator(`[data-key="${jogo.id}:lives"]`)).toHaveText('📺 3/2/2', { timeout: 20_000 });
    await expect(win.locator(`[data-key="${jogo.id}:lives"]`)).toHaveClass(/on/);
    expect(await win.locator(`[data-key="${jogo.id}:lives"]`).getAttribute('title')).toMatch(/^3 lives configuradas · 2 abertas · 2 ao vivo agora/);
    await expect(win.locator(`[data-key="${jogo2.id}:lives"]`)).toHaveCount(0);
    await expect(win.locator('#btn-lives')).toHaveText('📺 Lives 3/2/2');
    // clicar no contador leva a janela Lives à conta (na aba com mais lives ao vivo/abertas)
    await lw.selectOption('#lv-account', jogo2.id);
    await expect(lw.locator('#lv-account')).toHaveValue(jogo2.id);
    await win.click(`[data-key="${jogo.id}:lives"]`);
    await expect(lw.locator('#lv-account')).toHaveValue(jogo.id);
    // mesma partição da conta de jogo
    const part = await app.evaluate(({ webContents, session }, id) => {
      const ses = session.fromPartition(`persist:acct-${id}`);
      return webContents.getAllWebContents().filter((w) => w.session === ses).map((w) => w.getURL());
    }, jogo.id);
    expect(part).toEqual(expect.arrayContaining([`${base}/jogo`, `${base}/twitch/vivo1`, `${base}/kick/vivo-k`]));

    // limite 2 e mais uma da Twitch: Twitch antes da Kick, a da Kick vira reserva
    await lw.locator('details.lv-settings summary').click();
    await lw.fill('#lv-max-open', '2');
    await lw.locator('#lv-max-open').dispatchEvent('change');
    await lw.click('[data-platform=twitch]');
    await add('vivo2');
    await expect.poll(openUrls, { timeout: 20_000 }).toEqual([`${base}/twitch/vivo1`, `${base}/twitch/vivo2`]);
    await expect(lw.locator('#lv-count')).toHaveText('Lives 2/4');
    expect((await snap()).items['kick:vivo-k'].state).toBe('reserva');

    // arrastar não é testado aqui (unitário cobre a ordem); "Desligar tudo" só na Twitch → a reserva da Kick entra
    await lw.click('#lv-all-off');
    await expect.poll(openUrls, { timeout: 20_000 }).toEqual([`${base}/kick/vivo-k`]);
    const items = await lw.evaluate(() => window.lives.getState().then((s) => s.accounts[0].lives.items));
    expect(items.filter((x) => x.platform === 'twitch').every((x) => !x.enabled)).toBe(true);
    expect(items.find((x) => x.platform === 'kick').enabled).toBe(true);

    // barra da live selecionada
    await lw.click('[data-platform=kick]');
    await lw.click('.lv-item[data-key="kick:vivo-k"]');
    await expect(lw.locator('#lv-url')).toHaveText(`${base.replace('http://', '')}/kick/vivo-k`);
    await expect(lw.locator('#lv-state')).toHaveText('Ao vivo: a página está aberta e o vídeo está andando.', { timeout: 20_000 });
    await expect(lw.locator('#lv-points')).toHaveText('◆ 2.500 pontos');
    await expect(lw.locator('#lv-login')).toHaveText('Entrar na Kick');
    await expect.poll(async () => (await opened())[0]?.where).toBe('win'); // a live aparece dentro da janela
    await expect(lw.locator('#lv-mute')).toHaveText('🔇'); // sem som por padrão

    // "Abrir no navegador": endereço fixo do site real montado no main (nos e2e só registra)
    await lw.click('#lv-browser');
    await expect.poll(() => app.evaluate(() => globalThis.__idlexLives.browser())).toEqual(['https://kick.com/vivo-k']);
    // login: janela da própria plataforma na partição da conta
    await lw.click('#lv-login');
    await expect.poll(() => app.evaluate(() => globalThis.__idlexLives.logins())).toEqual([`${base}/kick/`]);

    // copiar a lista para a outra conta
    await lw.click('#lv-copy');
    await lw.check(`#copy-list input[value="${jogo2.id}"]`);
    await lw.click('#form-copy button[type=submit]');
    const copied = await lw.evaluate((id) => window.lives.getState().then((s) => s.accounts.find((a) => a.id === id).lives.items.map((x) => x.channel)), jogo2.id);
    expect(copied).toEqual(['morto1', 'vivo1', 'vivo-k', 'vivo2']);

    // migração: trazer os canais da conta antiga (a antiga continua existindo)
    await lw.click(`[data-legacy="${antiga.id}"]`);
    await expect(lw.locator('[data-count=kick]')).toHaveText('2');
    const accs = await win.evaluate(() => window.deck.getState().then((s) => s.config.accounts.map((a) => a.kind ?? 'game')));
    expect(accs).toEqual(['game', 'game', 'live']);

    // "Pausar tudo" fecha as lives; retomar abre de novo
    await win.evaluate(() => window.deck.pauseAll());
    await expect.poll(openUrls, { timeout: 10_000 }).toEqual([]);
    await expect(lw.locator('#lv-placeholder')).toContainText('Pausado');
    await win.evaluate(() => window.deck.resumeAll());
    await expect.poll(async () => (await openUrls()).length, { timeout: 20_000 }).toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});

test('1.3.7: canal no ar com o player parado continua aberto; reprise em canal offline não conta como ao vivo', async () => {
  test.setTimeout(60_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-lives3-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData, { IDLEX_E2E_LIVES_SERVER: base }) });
  try {
    expect(await app.evaluate(({ app: a }) => a.commandLine.hasSwitch('disable-accelerated-video-decode'))).toBe(true);
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    const jogo = await win.evaluate((u) => window.deck.addAccount('Jogo', u), `${base}/jogo`);
    const lwPromise = app.waitForEvent('window', { predicate: (p) => p.url().includes('lives.html') });
    await win.click('#btn-lives');
    const lw = await lwPromise;
    await lw.waitForFunction(() => typeof window.lives?.getState === 'function');
    for (const c of ['parado1', 'reprise1']) await lw.evaluate(([id, name]) => window.lives.add(id, 'twitch', name), [jogo.id, c]);
    const events = async () => (await win.evaluate((id) => window.deck.listEvents(id), jogo.id)).filter((e) => e.type === 'live').map((e) => e.detail);
    const reloads = async () => (await events()).filter((d) => d.startsWith('twitch/parado1: vídeo sem andar')).length;
    const count = async (re) => (await events()).filter((d) => re.test(d)).length;
    await expect.poll(() => count(/^twitch\/reprise1: encerrada \(canal offline, tocando reprise há \d+ s\)/), { timeout: 20_000 }).toBeGreaterThan(0);
    // 1.3.8: a janela diz que é reprise (entre uma reconferida e outra)
    await expect(lw.getByText('offline (reprise)').first()).toBeVisible({ timeout: 15_000 });
    await expect.poll(reloads, { timeout: 25_000 }).toBeGreaterThan(0);
    await lw.waitForTimeout(3_000);
    expect(await count(/^twitch\/parado1: encerrada/)).toBe(0);
    expect(await count(/^twitch\/reprise1: (ao vivo|vídeo sem andar)/)).toBe(0);
    const items = await app.evaluate((_e, id) => globalThis.__idlexLives.snapshot().accounts[id].items, jogo.id);
    expect(items['twitch:parado1']).toMatchObject({ state: 'trocando', open: true });
  } finally {
    await app.close();
  }
});
