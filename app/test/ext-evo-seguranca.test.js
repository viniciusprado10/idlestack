// Evo Assistente: verificações estáticas de segurança do pacote (manifest e fontes).
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { analyzeManifest } from '../src/main/extensions/manifest.js';

const EXT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'extensoes', 'evo-assistente');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));

function arquivos(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    return d.isDirectory() ? arquivos(p) : /\.(js|html)$/.test(d.name) ? [p] : [];
  });
}
const fontes = arquivos(path.join(EXT, 'src')).map((f) => ({ rel: path.relative(EXT, f).replaceAll('\\', '/'), texto: fs.readFileSync(f, 'utf8') }));
/** Código sem comentários (// e /* *\/) para as buscas. */
const codigo = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');

describe('Evo Assistente: manifest', () => {
  it('MV3, só storage e só o host do jogo', () => {
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions).toEqual(['storage']);
    expect(manifest.host_permissions).toEqual(['https://evolutionidleworld.com.br/*']);
    for (const cs of manifest.content_scripts) expect(cs.matches).toEqual(['https://evolutionidleworld.com.br/*']);
    expect(manifest.background).toBeUndefined();
    expect(manifest.externally_connectable).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
  });

  it('todos os arquivos citados existem', () => {
    const citados = [...manifest.content_scripts.flatMap((c) => c.js), manifest.action.default_popup];
    for (const f of citados) expect(fs.existsSync(path.join(EXT, f)), f).toBe(true);
  });

  it('o analisador do MultiDeck não acha perigo (só o aviso de world: MAIN)', () => {
    const porNome = Object.fromEntries(fontes.map((f) => [f.rel, f.texto]));
    const r = analyzeManifest(manifest, { files: Object.keys(porNome), readText: (n) => porNome[n] ?? null });
    expect(r.danger).toEqual([]);
    expect(r.mainWorld).toBe(true);
  });
});

describe('Evo Assistente: fontes', () => {
  const PROIBIDO = [
    [/\bfetch\s*\(/, 'fetch'],
    [/XMLHttpRequest/, 'XHR'],
    [/new\s+WebSocket\s*\(/, 'WebSocket novo'],
    [/sendBeacon|EventSource|importScripts|navigator\.connect/, 'outra rede'],
    [/\beval\s*\(|new\s+Function\s*\(|setTimeout\(\s*['"`]/, 'código dinâmico'],
    [/innerHTML|outerHTML|insertAdjacentHTML|document\.write/, 'HTML a partir de texto'],
    [/document\.cookie|indexedDB|sessionStorage/, 'dados da conta'],
    [/idledeck/i, 'meta tag/integração do IdleDeck'],
    [/chrome\.(cookies|tabs|scripting|webRequest|debugger)/, 'API fora do mínimo'],
  ];
  // única exceção de rede: src/wiki.js lê páginas públicas da wiki do próprio jogo (testada abaixo)
  for (const [re, nome] of PROIBIDO) {
    it(`sem ${nome}`, () => {
      const achados = fontes.filter((f) => re.test(codigo(f.texto)) && !(nome === 'fetch' && f.rel === 'src/wiki.js')).map((f) => f.rel);
      expect(achados).toEqual([]);
    });
  }

  it('wiki.js: só GET da wiki do mesmo site, sem cookies, sem redirecionar, com limite', () => {
    const t = codigo(fontes.find((f) => f.rel === 'src/wiki.js').texto);
    expect(t.match(/\bfetch\s*\(/g)).toHaveLength(1);
    expect(t).toContain(String.raw`const RE_CAMINHO = /^\/wiki\/(digimon(\/[a-z0-9][a-z0-9-]{0,47})?|sistemas\/cacadas)$/;`);
    expect(t).toMatch(/credentials: 'omit'/);
    expect(t).toMatch(/redirect: 'error'/);
    expect(t).toMatch(/new URL\(caminho, location\.origin\)/);
    expect(t).toMatch(/origin !== location\.origin/);
    expect(t).not.toMatch(/POST|body:|headers:\s*\{/);
  });

  it('localStorage: só lido em pagina.js, e só a chave do Auto-Farm', () => {
    const comLS = fontes.filter((f) => /localStorage/.test(codigo(f.texto))).map((f) => f.rel);
    expect(comLS).toEqual(['src/pagina.js']);
    const t = codigo(fontes.find((f) => f.rel === 'src/pagina.js').texto);
    expect(t.match(/localStorage/g)).toHaveLength(1);
    expect(t).toMatch(/lerChave\.call\(globalThis\.localStorage, CHAVE_FARM\)/);
    expect(t).toMatch(/const CHAVE_FARM = 'digimon_farm_cfg';/);
    expect(t).not.toMatch(/setItem|removeItem|clear\(|session_token/);
  });

  it('só um evento é emitido no socket do jogo (change_zone) e só pela ação "ir-e-farmar"', () => {
    const t = codigo(fontes.find((f) => f.rel === 'src/pagina.js').texto);
    expect(t.match(/enviarNoSocket\.call\(/g)).toHaveLength(1);
    expect(t).toMatch(/enviarNoSocket\.call\(socket, P\.quadroMudarZona\(zonaId\)\)/);
    const p = codigo(fontes.find((f) => f.rel === 'src/protocolo.js').texto);
    expect(p.match(/JSON\.stringify\(/g)).toHaveLength(1);
  });

  it('o pedido de ação exige clique real (isTrusted) e o canal exige nonce', () => {
    const c = codigo(fontes.find((f) => f.rel === 'src/conteudo.js').texto);
    expect(c).toMatch(/ev\.isTrusted !== true/);
    expect(c).toMatch(/m\.nonce !== nonce/);
    expect(c).toMatch(/stopImmediatePropagation/);
    expect(codigo(fontes.find((f) => f.rel === 'src/pagina.js').texto)).toMatch(/m\.nonce !== nonce/);
  });
});
