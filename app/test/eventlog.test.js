// 1.3.2: registro de eventos por conta — só local, endereços sem consulta/fragmento, repetições agrupadas,
// limite em memória e no arquivo, recuperação depois de reiniciar e a allowlist de IPC.
import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COLLAPSE_MS, EVENT_FILE, EventLog, MAX_FILE_BYTES, MAX_PER_ACCOUNT, formatEvents, safeUrl } from '../src/main/eventlog.js';

vi.mock('electron', () => ({}));
const { validate } = await import('../src/main/ipc.js');

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';
const clock = (start = 1_000_000) => {
  let t = start;
  const now = () => t;
  now.add = (ms) => (t += ms);
  return now;
};

describe('safeUrl', () => {
  it('tira consulta, fragmento, usuário e senha', () => {
    expect(safeUrl('https://u:s@jogo.com/play?token=abc#x')).toBe('https://jogo.com/play');
    expect(safeUrl('wss://srv.jogo.com:8443/ws?sid=1')).toBe('wss://srv.jogo.com:8443/ws');
    expect(safeUrl('file:///C:/x')).toBe('file:');
    expect(safeUrl('lixo')).toBe('');
  });
});

describe('EventLog em memória', () => {
  it('por conta + gerais, mais recente primeiro', () => {
    const now = clock();
    const log = new EventLog({ now });
    log.add(A, 'ligada', 'https://jogo.com/');
    now.add(10);
    log.add(null, 'modo-jogo', 'ligado');
    now.add(10);
    log.add(B, 'caiu', 'crashed');
    now.add(10);
    log.add(A, 'conexao', 'wss://srv/ws');
    expect(log.list(A).map((e) => e.type)).toEqual(['conexao', 'modo-jogo', 'ligada']);
    expect(log.list(B).map((e) => e.type)).toEqual(['caiu', 'modo-jogo']);
  });
  it('repetição em até 2 s vira uma linha com contagem', () => {
    const now = clock();
    const log = new EventLog({ now });
    log.add(A, 'conexao', 'wss://srv/ws');
    now.add(COLLAPSE_MS);
    log.add(A, 'conexao', 'wss://srv/ws');
    now.add(COLLAPSE_MS + 1);
    log.add(A, 'conexao', 'wss://srv/ws');
    expect(log.list(A).map((e) => e.count)).toEqual([1, 2]);
  });
  it('limite por conta e detalhe curto, sem quebras de linha', () => {
    const log = new EventLog({ now: clock() });
    for (let i = 0; i < MAX_PER_ACCOUNT + 50; i++) log.add(A, 'rota', `/p${i}`);
    expect(log.list(A).length).toBe(MAX_PER_ACCOUNT);
    const e = log.add(A, 'x', `a\nb${'z'.repeat(500)}`);
    expect(e.detail).not.toMatch(/\n/);
    expect(e.detail.length).toBe(200);
    expect(log.add(42, 'x')).toBeNull();
  });
  it('conta removida some', () => {
    const log = new EventLog({ now: clock() });
    log.add(A, 'ligada');
    log.forget(A);
    expect(log.list(A)).toEqual([]);
  });
  it('texto para copiar', () => {
    const now = clock(new Date(2026, 11, 14, 18, 3, 7).getTime());
    const log = new EventLog({ now });
    log.add(null, 'modo-jogo', 'ligado');
    log.add(A, 'conexao', 'wss://srv/ws');
    log.add(A, 'conexao', 'wss://srv/ws');
    const text = formatEvents(log.list(A), 'Registro — Digimon');
    expect(text.split('\n')[0]).toBe('Registro — Digimon');
    expect(text).toContain('14/12 18:03:07  Jogo abriu conexão com o servidor — wss://srv/ws (×2)');
    expect(text).toContain('Modo jogo [geral] — ligado');
  });
});

describe('EventLog no arquivo', () => {
  it('grava uma linha por evento, recupera ao reabrir (agrupadas uma vez) e gira acima de 1 MB', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'idlestack-ev-'));
    const now = clock();
    const log = new EventLog({ dir, now });
    log.add(A, 'ligada', 'https://jogo.com/');
    now.add(10);
    log.add(A, 'conexao', 'wss://srv/ws');
    now.add(10);
    log.add(A, 'conexao', 'wss://srv/ws');
    now.add(10);
    log.add(null, 'sistema', 'PC saiu da suspensão');
    const lines = fs.readFileSync(path.join(dir, EVENT_FILE), 'utf8').trim().split('\n');
    expect(lines.length).toBe(4); // a repetição regrava a linha com a contagem nova
    const again = new EventLog({ dir, now });
    expect(again.list(A).map((e) => [e.type, e.count])).toEqual([
      ['sistema', 1],
      ['conexao', 2],
      ['ligada', 1],
    ]);
    fs.writeFileSync(path.join(dir, EVENT_FILE), `${'x'.repeat(MAX_FILE_BYTES + 10)}\n`);
    again.add(A, 'rota', '/novo');
    expect(fs.existsSync(path.join(dir, `${EVENT_FILE}.1`))).toBe(true);
    expect(fs.statSync(path.join(dir, EVENT_FILE)).size).toBeLessThan(1000);
    // arquivo com lixo: só as linhas válidas entram
    fs.writeFileSync(path.join(dir, EVENT_FILE), 'lixo\n{"at":"x"}\n{"at":5,"id":null,"type":"app","detail":"ok"}\n');
    expect(new EventLog({ dir, now }).list(A)).toEqual([{ at: 5, id: null, type: 'app', detail: 'ok', count: 1 }]);
  });
});

describe('IPC do registro', () => {
  it('validadores', () => {
    expect(validate('events:list', { id: A })).toEqual({ id: A });
    expect(validate('events:copy', { id: A })).toEqual({ id: A });
    expect(() => validate('events:list', { id: 'x' })).toThrow();
    expect(() => validate('events:openFolder', { path: 'C:/' })).toThrow();
  });
});
