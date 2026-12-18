// Evo Assistente 1.0 (extensoes/evo-assistente): manifest mínimo e o descanso automático numa página simulada.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { analyzeManifest } from '../src/main/extensions/manifest.js';

const EXT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'extensoes', 'evo-assistente');
const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
const CODE = fs.readFileSync(path.join(EXT, 'src', 'descanso.js'), 'utf8');

/** Página falsa: endereço, histórico, ouvintes de entrada e relógio controlado (vi fake timers). */
function pagina(href = 'https://evolutionidleworld.com.br/play?x=1') {
  const listeners = {};
  const win = {
    location: { href },
    history: { state: { s: 1 }, replaceState: vi.fn((st, _t, url) => (win.location.href = url)) },
    addEventListener: (type, fn) => (listeners[type] ??= []).push(fn),
    setInterval,
    URL,
    Date, // relógio do teste (vi fake timers)
  };
  win.globalThis = win;
  vm.runInNewContext(CODE, win);
  const input = (type, isTrusted = true) => (listeners[type] ?? []).forEach((fn) => fn({ isTrusted }));
  const publicar = () => {
    const chamadas = [];
    win.__eiwVideo = { descanso: (on) => chamadas.push(on) };
    return chamadas;
  };
  return { win, input, publicar };
}

describe('Evo Assistente 1.0: manifest', () => {
  it('MV3, sem permissões, só o site do jogo, um script no início da página', () => {
    expect(manifest).toMatchObject({ manifest_version: 3, name: 'Evo Assistente', version: '1.0.0' });
    expect(manifest.permissions).toBeUndefined();
    expect(manifest.host_permissions).toBeUndefined();
    expect(manifest.action).toBeUndefined();
    expect(manifest.background).toBeUndefined();
    expect(manifest.web_accessible_resources).toBeUndefined();
    expect(manifest.content_scripts).toEqual([{ matches: ['https://evolutionidleworld.com.br/*'], js: ['src/descanso.js'], run_at: 'document_start', world: 'MAIN' }]);
    expect(fs.readdirSync(path.join(EXT, 'src'))).toEqual(['descanso.js']);
  });

  it('o analisador do IdleStack não acha perigo (só o aviso de world: MAIN)', () => {
    const r = analyzeManifest(manifest, { files: ['src/descanso.js'], readText: (n) => (n === 'src/descanso.js' ? CODE : null) });
    expect(r.danger).toEqual([]);
    expect(r.mainWorld).toBe(true);
  });

  it('o código não tem rede, armazenamento, clique, tecla nem troca de zona', () => {
    const semComentarios = CODE.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
    expect(semComentarios).not.toMatch(/fetch|XMLHttpRequest|WebSocket|localStorage|sessionStorage|indexedDB|cookie|chrome\.|dispatchEvent|\.click\(|KeyboardEvent|MouseEvent|change_zone|eval|innerHTML|postMessage/);
  });
});

describe('Evo Assistente 1.0: descanso automático', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('põe ?video no endereço sem recarregar e mantém o resto; não repete se já tem', () => {
    const { win } = pagina('https://evolutionidleworld.com.br/play?x=1#a');
    expect(win.history.replaceState).toHaveBeenCalledTimes(1);
    expect(win.location.href).toBe('https://evolutionidleworld.com.br/play?x=1&video=#a');
    expect(win.history.replaceState.mock.calls[0][0]).toEqual({ s: 1 }); // estado do histórico preservado
    const outra = pagina('https://evolutionidleworld.com.br/play?video');
    expect(outra.win.history.replaceState).not.toHaveBeenCalled();
  });

  it('o jogo publica a função: espera ~8 s e liga o descanso uma vez', () => {
    const { publicar } = pagina();
    vi.advanceTimersByTime(30_000); // sem a função (login, carregando): nada
    const chamadas = publicar();
    vi.advanceTimersByTime(7_000);
    expect(chamadas).toEqual([]);
    vi.advanceTimersByTime(3_000);
    expect(chamadas).toEqual([true]);
    vi.advanceTimersByTime(60_000);
    expect(chamadas).toEqual([true]); // uma vez por carregamento (sair do descanso vale)
  });

  it('o mundo carregou de novo (função nova): liga de novo', () => {
    const { win, publicar } = pagina();
    publicar();
    vi.advanceTimersByTime(10_000);
    delete win.__eiwVideo; // cena reiniciada
    vi.advanceTimersByTime(2_000);
    const segunda = publicar();
    vi.advanceTimersByTime(10_000);
    expect(segunda).toEqual([true]);
  });

  it('jogador usando a conta (clique/tecla de verdade nos últimos 2 min): não liga; eventos de script não contam', () => {
    const { input, publicar } = pagina();
    input('pointerdown', false);
    input('keydown', false);
    const a = publicar();
    vi.advanceTimersByTime(10_000);
    expect(a).toEqual([true]);

    const p = pagina();
    p.input('keydown'); // digitou (ex.: entrando na conta)
    const b = p.publicar();
    vi.advanceTimersByTime(60_000);
    expect(b).toEqual([]);
  });

  it('função que falha ou some não quebra nada', () => {
    const { win } = pagina();
    win.__eiwVideo = { descanso: () => { throw new Error('mudou'); } };
    expect(() => vi.advanceTimersByTime(10_000)).not.toThrow();
    win.__eiwVideo = { descanso: 'não é função' };
    expect(() => vi.advanceTimersByTime(10_000)).not.toThrow();
  });
});
