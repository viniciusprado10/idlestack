// Contas "Live (Kick)": validação de canal, URL montada no main, rotação quando o canal fica offline.
import { describe, it, expect } from 'vitest';
import { LiveRotation, channelFromUrl, channelUrl, cleanSample, isChannelName, liveCellLabel, parseChannels, sanitizeChannels } from '../src/shared/live.js';
import { sanitizeAccount } from '../src/main/config.js';
import { VALIDATORS } from '../src/main/ipc.js';
import { LIVE_PROBE } from '../src/main/live.js';

const ID = '11111111-2222-4333-8444-555555555555';
const T = { sampleMs: 1, offlineSamples: 3, recheckMs: 1000, priorityMs: 10_000, returnAfterInputMs: 0 };
const play = (t) => ({ video: true, playing: true, t });
const dead = { video: false, playing: false, t: 0 };

describe('canais', () => {
  it('valida o nome [A-Za-z0-9_-]{1,25}', () => {
    for (const ok of ['a', 'Canal_1', 'x-y', 'a'.repeat(25)]) expect(isChannelName(ok)).toBe(true);
    for (const bad of ['', 'a'.repeat(26), 'a b', 'a/b', '../x', 'á', 'a?x=1', 'a#b', null, 5]) expect(isChannelName(bad)).toBe(false);
  });
  it('lista limpa: sem inválidos, sem repetidos (maiúsculas iguais), máximo 20', () => {
    expect(sanitizeChannels(['a', 'A', 'b/c', 'b'])).toEqual(['a', 'b']);
    expect(sanitizeChannels(Array.from({ length: 30 }, (_, i) => `c${i}`))).toHaveLength(20);
    expect(sanitizeChannels('a')).toEqual([]);
  });
  it('parseChannels aceita linhas/vírgulas e o endereço do canal; aponta inválidos', () => {
    expect(parseChannels('um\ndois, https://kick.com/tres\nkick.com/um')).toEqual({ channels: ['um', 'dois', 'tres'], invalid: [] });
    expect(parseChannels('ok https://outro.com/x').invalid).toEqual(['https://outro.com/x']);
  });
  it('URL montada só com a base fixa; canal da URL só na mesma origem', () => {
    expect(channelUrl('abc')).toBe('https://kick.com/abc');
    expect(() => channelUrl('../evil')).toThrow();
    expect(channelFromUrl('https://kick.com/abc?x=1')).toBe('abc');
    expect(channelFromUrl('https://kick.com.evil.io/abc')).toBe(null);
    expect(channelFromUrl('lixo')).toBe(null);
  });
  it('amostra da página: só booleanos e número finito passam', () => {
    expect(cleanSample({ video: 'sim', playing: 1, t: 'x' })).toEqual({ video: false, playing: false, t: 0 });
    expect(cleanSample(null)).toEqual({ video: false, playing: false, t: 0 });
  });
  it('a sonda é fixa e não lê cookies, armazenamento nem a página inteira', () => {
    expect(LIVE_PROBE).not.toMatch(/cookie|localStorage|sessionStorage|indexedDB|innerText|innerHTML|outerHTML|fetch|token|XMLHttpRequest|postMessage|location|body/i);
    // 1.2.0: um único texto lido — o do saldo de pontos, cortado em 16 caracteres e só se parecer número
    expect(LIVE_PROBE.match(/textContent/g)).toHaveLength(1);
    expect(LIVE_PROBE).toMatch(/String\(pts\.textContent\)\.trim\(\)\.slice\(0, 16\)/);
  });
  it('1.3.4: a sonda prefere o maior vídeo TOCANDO (anúncio/prévia parados maiores não enganam)', () => {
    const v = (w, h, paused, t) => ({ clientWidth: w, clientHeight: h, paused, ended: false, readyState: 4, currentTime: t });
    const run = (videos) => new Function('document', `return ${LIVE_PROBE}`)({ querySelectorAll: () => videos, querySelector: () => null });
    expect(run([v(1280, 720, true, 1), v(640, 360, false, 42)])).toMatchObject({ video: true, playing: true, t: 42 });
    expect(run([v(640, 360, true, 1), v(1280, 720, true, 9)])).toMatchObject({ video: true, playing: false, t: 9 }); // nenhum tocando: o maior
    expect(run([])).toMatchObject({ video: false, playing: false });
  });
  it('1.3.7: a sonda diz se o canal está no ar, offline ou se não dá para saber', () => {
    const run = (sel) => new Function('document', `return ${LIVE_PROBE}`)({ querySelectorAll: () => [], querySelector: (s) => (sel && s.includes(sel) ? { textContent: '' } : null) }).air;
    expect(run('animated-channel-viewers-count')).toBe(true);
    expect(run('channel-status-info--offline')).toBe(false);
    expect(run(null)).toBe(null);
    const ad = (sel) => new Function('document', `return ${LIVE_PROBE}`)({ querySelectorAll: () => [], querySelector: (s) => (s.includes(sel) ? {} : null) }).ad;
    expect(ad('video-ad-label')).toBe(true);
    expect(ad('nada')).toBe(false);
  });
  it('rótulo da célula', () => {
    expect(liveCellLabel({ channel: 'abc', state: 'ao-vivo' })).toBe('📺 abc · ao vivo');
    expect(liveCellLabel(null)).toBe('');
  });
});

describe('config e IPC', () => {
  it('conta live: URL sempre do primeiro canal, sem som por padrão; sem canal válido = descartada', () => {
    const acc = sanitizeAccount({ id: ID, kind: 'live', channels: ['x', 'bad/1', 'y'], url: 'https://evil.example/' });
    expect(acc).toMatchObject({ kind: 'live', channels: ['x', 'y'], url: 'https://kick.com/x', muted: true });
    expect(sanitizeAccount({ id: ID, kind: 'live', channels: ['../'] })).toBe(null);
    const game = sanitizeAccount({ id: ID, url: 'https://jogo.example/' });
    expect(game.kind).toBeUndefined();
    expect(game.muted).toBe(false);
  });
  it('accounts:add live exige 1–20 canais válidos e ignora url', () => {
    expect(VALIDATORS['accounts:add']({ name: 'L', kind: 'live', channels: ['a', 'b'], url: 'https://evil/' })).toEqual({ name: 'L', kind: 'live', channels: ['a', 'b'] });
    expect(() => VALIDATORS['accounts:add']({ kind: 'live', channels: [] })).toThrow();
    expect(() => VALIDATORS['accounts:add']({ kind: 'live', channels: ['a', 'A'] })).toThrow();
    expect(() => VALIDATORS['accounts:add']({ kind: 'live', channels: ['a b'] })).toThrow();
    expect(() => VALIDATORS['accounts:add']({ kind: 'outro', url: 'https://x.example/' })).toThrow();
    expect(() => VALIDATORS['accounts:update']({ id: ID, channels: ['ok', 'x'.repeat(26)] })).toThrow();
  });
});

describe('rotação', () => {
  it('vídeo andando = ao vivo; parado N amostras = próximo canal da lista', () => {
    const r = new LiveRotation(['a', 'b', 'c'], T);
    expect(r.observe(play(1), 0)).toBe(null);
    expect(r.observe(play(2), 1)).toBe(null);
    expect(r.snapshot()).toMatchObject({ channel: 'a', state: 'ao-vivo' });
    expect(r.observe(play(2), 2)).toBe(null); // tempo não andou (travou)
    expect(r.observe(dead, 3)).toBe(null);
    expect(r.observe(dead, 4)).toEqual({ load: 1 });
    expect(r.snapshot()).toMatchObject({ channel: 'b', state: 'trocando' });
  });
  it('vídeo existente mas parado não conta como ao vivo', () => {
    const r = new LiveRotation(['a', 'b'], T);
    for (let i = 0; i < 2; i++) expect(r.observe({ video: true, playing: false, t: 5 }, i)).toBe(null);
    expect(r.observe({ video: true, playing: false, t: 5 }, 3)).toEqual({ load: 1 });
  });
  it('todos offline: descarrega e reconfere do primeiro depois do intervalo', () => {
    const r = new LiveRotation(['a', 'b'], T);
    for (let i = 0; i < 2; i++) r.observe(dead, i);
    expect(r.observe(dead, 2)).toEqual({ load: 1 });
    for (let i = 0; i < 2; i++) r.observe(dead, 3 + i);
    expect(r.observe(dead, 5)).toEqual({ idle: true });
    expect(r.snapshot().state).toBe('offline');
    expect(r.observe(dead, 500)).toBe(null);
    expect(r.observe(dead, 1005)).toEqual({ load: 0 });
  });
  it('canal de reserva ao vivo há muito tempo: tenta de novo o primeiro', () => {
    const r = new LiveRotation(['a', 'b'], T);
    for (let i = 0; i < 3; i++) r.observe(dead, i);
    r.observe(play(1), 10);
    r.observe(play(2), 11);
    expect(r.snapshot()).toMatchObject({ channel: 'b', state: 'ao-vivo' });
    expect(r.observe(play(3), 11 + 10_000)).toEqual({ load: 0 });
  });
});
