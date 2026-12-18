// 1.3.6: Evo Assistente 1.0 + aviso de "o jogo recarregou sozinho", contra um JOGO FALSO local. A página falsa só
// publica window.__eiwVideo.descanso quando o endereço tem ?video (como o jogo de verdade). O manifest real não muda:
// o teste instala uma cópia com o host local.
import { test, expect, _electron as electron } from '@playwright/test';
import { e2eEnv } from './helpers/env.js';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const appDir = path.join(here, '..');
const EXT = path.join(appDir, '..', 'extensoes', 'evo-assistente');

const JOGO = `<!doctype html><html><head><meta charset="utf-8"><title>jogo falso</title></head><body>
<p>jogo</p><script>
document.body.dataset.descanso = 'nao';
window.__cargas = Number(sessionStorage.getItem('cargas') || 0) + 1;
sessionStorage.setItem('cargas', String(window.__cargas));
// o "mundo" entra 1 s depois de carregar; a função só existe no modo ?video
setTimeout(() => {
  if (new URLSearchParams(location.search).has('video')) {
    window.__eiwVideo = { descanso: (on) => { document.body.dataset.descanso = on ? 'sim' : 'nao'; return on; } };
  }
}, 1000);
</script></body></html>`;

let server;
let base;
test.beforeAll(async () => {
  server = http.createServer((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(JOGO);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.afterAll(() => server?.close());

function copiaDeTeste() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-evo-'));
  fs.cpSync(EXT, dir, { recursive: true });
  const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
  for (const cs of m.content_scripts) cs.matches = ['http://127.0.0.1/*'];
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(m, null, 2));
  return dir;
}

function noJogo(app, id, js) {
  return app.evaluate(
    async ({ webContents, session }, [accId, code]) => {
      const ses = session.fromPartition(`persist:acct-${accId}`);
      const wc = webContents.getAllWebContents().filter((w) => !w.isDestroyed() && w.session === ses && w.getURL().startsWith('http')).sort((a, b) => b.id - a.id)[0];
      if (!wc) throw new Error('jogo da conta não encontrado');
      return wc.executeJavaScript(code, true);
    },
    [id, js],
  );
}

test('Evo Assistente 1.0 liga o descanso do jogo ao carregar; o IdleStack avisa quando o jogo recarrega sozinho', async () => {
  test.setTimeout(120_000);
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-e2e-evo-data-'));
  const app = await electron.launch({ args: ['.'], cwd: appDir, env: e2eEnv(userData) });
  try {
    const win = await app.firstWindow();
    await win.waitForFunction(() => typeof window.deck?.getState === 'function');
    const dir = copiaDeTeste();
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [f] });
    }, dir);
    const { token, report } = await win.evaluate(() => window.deck.analyzeExtension('folder'));
    expect(report.name).toBe('Evo Assistente');
    expect(report.danger).toEqual([]);
    expect(report.mainWorld).toBe(true);
    const { id: extId } = await win.evaluate((t) => window.deck.installExtension(t, false, []), token);

    const acc = await win.evaluate((u) => window.deck.addAccount('Digimon', u), `${base}/play`);
    const outra = await win.evaluate((u) => window.deck.addAccount('Outra', u), `${base}/play`);
    await expect.poll(() => noJogo(app, acc.id, 'document.body?.dataset.descanso ?? null').catch(() => null), { timeout: 20_000 }).toBe('nao');
    const on = await win.evaluate(([e, a]) => window.deck.setExtensionEnabled(e, a, true), [extId, acc.id]);
    expect(on.reloaded).toEqual([acc.id]); // o IdleStack recarregou: não é "recarregou sozinho"

    // a extensão pôs ?video sem recarregar e ligou o descanso ~8 s depois de o "mundo" entrar
    await expect.poll(() => noJogo(app, acc.id, 'location.search').catch(() => null), { timeout: 20_000 }).toBe('?video=');
    await expect.poll(() => noJogo(app, acc.id, 'document.body.dataset.descanso').catch(() => null), { timeout: 30_000 }).toBe('sim');
    // a outra conta não tem a extensão: nada muda
    expect(await noJogo(app, outra.id, '[location.search, document.body.dataset.descanso]')).toEqual(['', 'nao']);

    const events = (id) => win.evaluate((i) => window.deck.listEvents(i), id);
    expect((await events(acc.id)).some((e) => e.type === 'recarregou-sozinha')).toBe(false);
    const alerts = () => app.evaluate(() => globalThis.__multideckAlerts.log().map((n) => n.title));

    // o próprio jogo recarrega a página (sem clique, sem o IdleStack pedir) → registro + aviso; o descanso volta
    await noJogo(app, acc.id, 'setTimeout(() => location.reload(), 50); true');
    await expect.poll(async () => (await events(acc.id)).some((e) => e.type === 'recarregou-sozinha'), { timeout: 20_000 }).toBe(true);
    await expect.poll(alerts, { timeout: 20_000 }).toContain('Digimon: o jogo recarregou sozinho');
    await expect.poll(() => noJogo(app, acc.id, 'window.__cargas').catch(() => null), { timeout: 20_000 }).toBe(3); // abrir, ligar a extensão, o jogo
    await expect.poll(() => noJogo(app, acc.id, 'document.body.dataset.descanso').catch(() => null), { timeout: 30_000 }).toBe('sim');

    // Recarregar pelo IdleStack não avisa
    const antes = (await alerts()).length;
    await win.evaluate((id) => window.deck.reloadAccount(id), outra.id);
    await expect.poll(async () => (await events(outra.id)).filter((e) => e.type === 'carregou').reduce((n, e) => n + e.count, 0), { timeout: 20_000 }).toBeGreaterThanOrEqual(2);
    await new Promise((r) => setTimeout(r, 4_000)); // passa o agrupamento dos avisos
    expect((await events(outra.id)).some((e) => e.type === 'recarregou-sozinha')).toBe(false);
    expect((await alerts()).length).toBe(antes);
  } finally {
    await app.close();
  }
});
