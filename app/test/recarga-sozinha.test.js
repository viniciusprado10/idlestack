// 1.3.6: o jogo recarregou a página sozinho (desconexão) → registro de eventos e aviso do Windows/celular.
import { describe, it, expect } from 'vitest';
import { SELF_RELOAD_INPUT_MS, selfReload } from '../src/main/accounts.js';
import { AlertTracker, ONE_SHOT, alertText } from '../src/main/alerts.js';
import { NTFY_EVENTS, eventKey, phoneMessage, sanitizePhone } from '../src/main/notify-ntfy.js';
import { EVENT_LABEL } from '../src/main/eventlog.js';

const A = '123e4567-e89b-42d3-a456-426614174000';
const B = '223e4567-e89b-42d3-a456-426614174000';
const config = { accounts: [{ id: A, name: 'Digimon', running: true }, { id: B, name: 'Outro', running: true }] };

describe('recarga feita pelo próprio jogo', () => {
  it('só conta se o IdleStack não pediu, não houve clique/tecla recente e não é conta live', () => {
    const now = 100_000;
    expect(selfReload({ expected: false, lastInputAt: 0, now })).toBe(true);
    expect(selfReload({ expected: true, lastInputAt: 0, now })).toBe(false); // abrir, Recarregar, tentar de novo
    expect(selfReload({ expected: false, lastInputAt: now - 1000, now })).toBe(false); // jogador clicou (entrar, sair)
    expect(selfReload({ expected: false, lastInputAt: now - SELF_RELOAD_INPUT_MS, now })).toBe(true);
    expect(selfReload({ expected: false, lastInputAt: 0, now, live: true })).toBe(false); // conta "Live (Kick)" troca de canal
    expect(EVENT_LABEL['recarregou-sozinha']).toMatch(/recarregou a página sozinho/);
  });

  it('aviso: entra na fila, sai depois do agrupamento e repete só depois do intervalo', () => {
    const t = new AlertTracker({ cooldownMs: 60_000, batchMs: 1_000 });
    t.observe({ config, status: { [A]: { status: 'ok' }, [B]: { status: 'ok' } }, now: 0 });
    t.noteEvent(A, 'reloaded', 10);
    expect(t.flush({ now: 500, names: { [A]: 'Digimon' } })).toBe(null); // ainda agrupando
    const n = t.flush({ now: 1_100, names: { [A]: 'Digimon' } });
    expect(n).toMatchObject({ title: 'Digimon: o jogo recarregou sozinho', accountId: A, events: [{ id: A, kind: 'down', status: 'reloaded' }] });
    expect(n.body).toMatch(/perdeu a conexão/);
    // de novo logo depois: espera o intervalo e então avisa (não é um estado que "já foi avisado")
    t.noteEvent(A, 'reloaded', 2_000);
    expect(t.flush({ now: 3_100, names: { [A]: 'Digimon' } })).toBe(null);
    expect(t.flush({ now: 61_200, names: { [A]: 'Digimon' } })).toMatchObject({ title: 'Digimon: o jogo recarregou sozinho' });
    // não gera "voltou" (o estado da conta não mudou)
    t.observe({ config, status: { [A]: { status: 'ok' }, [B]: { status: 'ok' } }, now: 62_000 });
    expect(t.flush({ now: 200_000 })).toBe(null);
  });

  it('não passa por cima de uma queda de verdade na fila; status desconhecido é ignorado', () => {
    const t = new AlertTracker({ cooldownMs: 60_000, batchMs: 1_000 });
    t.observe({ config, status: { [A]: { status: 'ok' } }, now: 0 });
    t.observe({ config, status: { [A]: { status: 'crashed' } }, now: 10 });
    t.noteEvent(A, 'reloaded', 20);
    expect(t.flush({ now: 2_000, names: { [A]: 'Digimon' } }).events[0].status).toBe('crashed');
    t.noteEvent(B, 'caiu', 20);
    expect(t.queue.has(B)).toBe(false);
    expect(ONE_SHOT).toEqual(['reloaded']);
  });

  it('várias contas juntas viram um resumo; celular tem chave própria, ligada por padrão', () => {
    expect(alertText([{ id: A, name: 'Digimon', kind: 'down', status: 'reloaded' }, { id: B, name: 'Outro', kind: 'down', status: 'crashed' }]).body).toBe('Com problema: Digimon, Outro.');
    expect(NTFY_EVENTS).toContain('reloaded');
    expect(eventKey({ kind: 'down', status: 'reloaded' })).toBe('reloaded');
    expect(sanitizePhone({}).events.reloaded).toBe(true);
    expect(sanitizePhone({ events: { reloaded: false } }).events.reloaded).toBe(false);
    expect(phoneMessage({ kind: 'down', status: 'reloaded' }, 'Digimon')).toMatchObject({ title: 'IdleStack: Digimon recarregou sozinho', priority: 'high' });
  });
});
