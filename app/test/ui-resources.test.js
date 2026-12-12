import { describe, it, expect } from 'vitest';
import {
  MEM_LIMIT_MIN,
  MEM_LIMIT_MAX,
  MEM_LIMIT_SUGGESTIONS,
  URL_SUGGESTIONS,
  formatDecimal,
  formatMB,
  formatCpu,
  formatUsage,
  usageLevel,
  levelText,
  levelIcon,
  isValidMemLimit,
  normalizeMemLimit,
  memLimitInputValue,
  parseMemLimit,
  MEM_LIMIT_ERROR_NUMBER,
  MEM_LIMIT_ERROR_RANGE,
  formatAgo,
  freedMB,
  optimizationText,
  optimizeTooltip,
  optimizeAllTargets,
  optimizeAllProgress,
  optimizeAllSummary,
  normalizeMetrics,
  usageDescription,
} from '../src/shared/resources.js';
import { accountPatch } from '../src/shared/ui-logic.js';

const MIN = 60_000;
const NOW = 1_800_000_000_000;

describe('constantes do contrato', () => {
  it('faixa do limite e sugestões', () => {
    expect([MEM_LIMIT_MIN, MEM_LIMIT_MAX]).toEqual([256, 16384]);
    expect(MEM_LIMIT_SUGGESTIONS).toEqual([512, 768, 1024, 1536, 2048]);
    for (const s of MEM_LIMIT_SUGGESTIONS) expect(isValidMemLimit(s)).toBe(true);
    expect(URL_SUGGESTIONS).toContain('https://pokeidle.io/app');
  });
});

describe('formatação pt-BR', () => {
  it('formatDecimal usa vírgula e omite ",0"', () => {
    expect(formatDecimal(1.25, 1)).toBe('1,3');
    expect(formatDecimal(1.2, 1)).toBe('1,2');
    expect(formatDecimal(2, 1)).toBe('2');
    expect(formatDecimal(2.04, 1)).toBe('2');
    expect(formatDecimal(1.5, 2)).toBe('1,5');
    expect(formatDecimal(-0.01, 1)).toBe('0');
    expect(formatDecimal(NaN)).toBe('—');
    expect(formatDecimal(12, 0)).toBe('12');
  });
  it('formatMB: MB inteiro abaixo de 1 GB, GB com uma casa acima', () => {
    expect(formatMB(412)).toBe('412 MB');
    expect(formatMB(412.6)).toBe('413 MB');
    expect(formatMB(0)).toBe('0 MB');
    expect(formatMB(1023.4)).toBe('1023 MB');
    expect(formatMB(1023.6)).toBe('1 GB'); // arredondaria para 1024 MB
    expect(formatMB(1024)).toBe('1 GB');
    expect(formatMB(1229)).toBe('1,2 GB');
    expect(formatMB(1536)).toBe('1,5 GB');
    expect(formatMB(16384)).toBe('16 GB');
  });
  it('formatMB: inválido vira travessão', () => {
    for (const v of [null, undefined, NaN, Infinity, -1, '412']) expect(formatMB(v)).toBe('—');
  });
  it('formatCpu: uma casa abaixo de 10%, inteiro acima', () => {
    expect(formatCpu(3)).toBe('3%');
    expect(formatCpu(3.04)).toBe('3%');
    expect(formatCpu(0.4)).toBe('0,4%');
    expect(formatCpu(0)).toBe('0%');
    expect(formatCpu(9.96)).toBe('10%');
    expect(formatCpu(12.4)).toBe('12%');
    expect(formatCpu(null)).toBe('—');
  });
  it('formatUsage no formato do cabeçalho e da barra', () => {
    expect(formatUsage({ ramMB: 412, cpu: 3 })).toBe('RAM 412 MB · CPU 3%');
    expect(formatUsage({ ramMB: 1229, cpu: 8 })).toBe('RAM 1,2 GB · CPU 8%');
    expect(formatUsage({ ramMB: 200 })).toBe('RAM 200 MB · CPU —');
    expect(formatUsage(null)).toBe('RAM — · CPU —');
  });
});

describe('nível de uso e limite', () => {
  it('usageLevel: warn ≥ 80%, over > limite, sem limite = ok', () => {
    expect(usageLevel(500, null)).toBe('ok');
    expect(usageLevel(500, 1000)).toBe('ok');
    expect(usageLevel(799.9, 1000)).toBe('ok');
    expect(usageLevel(800, 1000)).toBe('warn');
    expect(usageLevel(1000, 1000)).toBe('warn');
    expect(usageLevel(1000.1, 1000)).toBe('over');
    expect(usageLevel(null, 1000)).toBe('ok');
    expect(usageLevel(5000, 0)).toBe('ok');
  });
  it('texto e ícone do nível (não depender só da cor)', () => {
    expect(levelText('over', 768)).toBe('acima do limite de 768 MB');
    expect(levelText('warn', 2048)).toBe('perto do limite de 2 GB');
    expect(levelText('over', null)).toBe('acima do limite');
    expect(levelText('ok', 768)).toBe('');
    expect(levelIcon('over')).toBeTruthy();
    expect(levelIcon('warn')).toBeTruthy();
    expect(levelIcon('over')).not.toBe(levelIcon('warn'));
    expect(levelIcon('ok')).toBe('');
  });
  it('isValidMemLimit / normalizeMemLimit / memLimitInputValue', () => {
    expect(isValidMemLimit(256)).toBe(true);
    expect(isValidMemLimit(16384)).toBe(true);
    expect(isValidMemLimit(255)).toBe(false);
    expect(isValidMemLimit(16385)).toBe(false);
    expect(isValidMemLimit(512.5)).toBe(false);
    expect(isValidMemLimit('512')).toBe(false);
    expect(normalizeMemLimit(undefined)).toBe(null);
    expect(normalizeMemLimit(100)).toBe(null);
    expect(normalizeMemLimit(1024)).toBe(1024);
    expect(memLimitInputValue(1024)).toBe('1024');
    expect(memLimitInputValue(null)).toBe('');
    expect(memLimitInputValue(undefined)).toBe('');
  });
});

describe('parseMemLimit (campo "Limite de RAM (MB)")', () => {
  it('vazio = sem limite', () => {
    expect(parseMemLimit('')).toEqual({ ok: true, value: null });
    expect(parseMemLimit('   ')).toEqual({ ok: true, value: null });
    expect(parseMemLimit(null)).toEqual({ ok: true, value: null });
  });
  it('aceita inteiros na faixa, com espaços, "MB" ou ponto de milhar', () => {
    expect(parseMemLimit('1024')).toEqual({ ok: true, value: 1024 });
    expect(parseMemLimit(' 768 ')).toEqual({ ok: true, value: 768 });
    expect(parseMemLimit('1 536')).toEqual({ ok: true, value: 1536 });
    expect(parseMemLimit('2.048')).toEqual({ ok: true, value: 2048 });
    expect(parseMemLimit('512 MB')).toEqual({ ok: true, value: 512 });
    expect(parseMemLimit('256')).toEqual({ ok: true, value: 256 });
    expect(parseMemLimit('16384')).toEqual({ ok: true, value: 16384 });
  });
  it('fora da faixa: mensagem com os limites', () => {
    expect(parseMemLimit('255')).toEqual({ ok: false, error: MEM_LIMIT_ERROR_RANGE });
    expect(parseMemLimit('16385')).toEqual({ ok: false, error: MEM_LIMIT_ERROR_RANGE });
    expect(parseMemLimit('0')).toEqual({ ok: false, error: MEM_LIMIT_ERROR_RANGE });
    expect(MEM_LIMIT_ERROR_RANGE).toContain('256');
    expect(MEM_LIMIT_ERROR_RANGE).toContain('16384');
  });
  it('não numérico ou fracionário: pede inteiro', () => {
    for (const raw of ['abc', '1,5', '1.5', '-512', '1e3', '512.0', '0x400']) {
      expect(parseMemLimit(raw)).toEqual({ ok: false, error: MEM_LIMIT_ERROR_NUMBER });
    }
  });
});

describe('formatAgo', () => {
  it('faixas de tempo', () => {
    expect(formatAgo(NOW, NOW)).toBe('agora mesmo');
    expect(formatAgo(NOW - 30_000, NOW)).toBe('agora mesmo');
    expect(formatAgo(NOW - 50_000, NOW)).toBe('há 1 min');
    expect(formatAgo(NOW - 3 * MIN, NOW)).toBe('há 3 min');
    expect(formatAgo(NOW - 59 * MIN, NOW)).toBe('há 59 min');
    expect(formatAgo(NOW - 60 * MIN, NOW)).toBe('há 1 h');
    expect(formatAgo(NOW - 5 * 60 * MIN, NOW)).toBe('há 5 h');
    expect(formatAgo(NOW - 24 * 60 * MIN, NOW)).toBe('há 1 dia');
    expect(formatAgo(NOW - 72 * 60 * MIN, NOW)).toBe('há 3 dias');
  });
  it('futuro (relógio adiantado) e inválido', () => {
    expect(formatAgo(NOW + 10 * MIN, NOW)).toBe('agora mesmo');
    expect(formatAgo(null, NOW)).toBe('');
  });
});

describe('resultado da otimização', () => {
  it('freedMB nunca negativo', () => {
    expect(freedMB({ beforeMB: 500, afterMB: 380 })).toBe(120);
    expect(freedMB({ beforeMB: 300, afterMB: 320 })).toBe(0);
    expect(freedMB({ beforeMB: 300 })).toBe(null);
    expect(freedMB(null)).toBe(null);
  });
  it('optimizationText', () => {
    expect(optimizationText({ mode: 'light', beforeMB: 500, afterMB: 380 })).toBe('liberou 120 MB');
    expect(optimizationText({ mode: 'light', beforeMB: 2000, afterMB: 800 })).toBe('liberou 1,2 GB');
    expect(optimizationText({ mode: 'light', beforeMB: 300, afterMB: 300.2 })).toBe('nada para liberar');
    expect(optimizationText({ mode: 'full', beforeMB: 900, afterMB: 300 })).toBe('conta reiniciada, liberou 600 MB');
    expect(optimizationText({ mode: 'light' })).toBe('concluída');
  });
  it('optimizeTooltip com último resultado, há quanto tempo e motivo', () => {
    expect(optimizeTooltip(undefined, NOW)).toBe('Otimizar memória (não recarrega o jogo)');
    const manual = { at: NOW - 3 * MIN, mode: 'light', reason: 'manual', beforeMB: 520, afterMB: 400 };
    expect(optimizeTooltip(manual, NOW)).toBe('Otimizar memória (não recarrega o jogo)\nÚltima (manual): liberou 120 MB há 3 min');
    const auto = { at: NOW - 2 * 60 * MIN, mode: 'full', reason: 'auto', beforeMB: 1600, afterMB: 400 };
    expect(optimizeTooltip(auto, NOW)).toContain('Última (automática): conta reiniciada, liberou 1,2 GB há 2 h');
  });
});

describe('"Otimizar todas"', () => {
  const config = {
    accounts: [
      { id: 'a', running: true },
      { id: 'b', running: false },
      { id: 'c', running: true },
    ],
  };
  it('alvos: só as ligadas, na ordem', () => {
    expect(optimizeAllTargets(config)).toEqual(['a', 'c']);
    expect(optimizeAllTargets({})).toEqual([]);
  });
  it('alvos: a conta em foco é reiniciada por último', () => {
    expect(optimizeAllTargets({ ...config, focusedId: 'a' })).toEqual(['c', 'a']);
    expect(optimizeAllTargets({ ...config, focusedId: 'b' })).toEqual(['a', 'c']);
  });
  it('progresso', () => {
    expect(optimizeAllProgress(0, 3)).toBe('Otimizando 1/3…');
    expect(optimizeAllProgress(2, 3)).toBe('Otimizando 3/3…');
    expect(optimizeAllProgress(5, 3)).toBe('Otimizando 3/3…');
  });
  it('resumo soma o liberado e conta falhas', () => {
    const r = (b, a) => ({ result: { mode: 'light', beforeMB: b, afterMB: a } });
    expect(optimizeAllSummary([r(500, 380), r(400, 180)])).toBe('Liberou 340 MB em 2 contas');
    expect(optimizeAllSummary([r(500, 380), { error: 'x' }])).toBe('Liberou 120 MB em 1 conta (1 falhou)');
    expect(optimizeAllSummary([{ error: 'x' }, { error: 'y' }])).toBe('Nenhuma conta otimizada (2 falharam)');
    expect(optimizeAllSummary([r(2000, 500), r(1000, 300)])).toBe('Liberou 2,1 GB em 2 contas');
    expect(optimizeAllSummary([])).toBe('Nenhuma conta ligada para otimizar');
  });
});

describe('normalizeMetrics (evento `metrics`)', () => {
  it('mantém o formato do contrato', () => {
    const raw = {
      at: NOW,
      cores: 8,
      app: { ramMB: 1229, cpu: 8 },
      accounts: {
        a: { ramMB: 412, cpu: 3, limitMB: null, level: 'ok' },
        b: { ramMB: 900, cpu: 1.5, limitMB: 768, level: 'over' },
      },
    };
    expect(normalizeMetrics(raw)).toEqual({
      at: NOW,
      cores: 8,
      app: { ramMB: 1229, cpu: 8 },
      accounts: {
        a: { ramMB: 412, cpu: 3, limitMB: null, level: 'ok' },
        b: { ramMB: 900, cpu: 1.5, limitMB: 768, level: 'over' },
      },
    });
  });
  it('dados estranhos não quebram: nível recalculado, números inválidos viram null, contas vazias somem', () => {
    const out = normalizeMetrics({
      app: 'x',
      accounts: {
        a: { ramMB: 700, cpu: 'muito', limitMB: 768, level: 'roxo' },
        b: { ramMB: 'x', cpu: null },
        c: null,
        d: { ramMB: 300, cpu: 1, limitMB: 5 },
      },
    });
    expect(out.app).toBe(null);
    expect(out.at).toBe(null);
    expect(out.accounts.a).toEqual({ ramMB: 700, cpu: null, limitMB: 768, level: 'warn' });
    expect(out.accounts.b).toBeUndefined();
    expect(out.accounts.c).toBeUndefined();
    expect(out.accounts.d).toEqual({ ramMB: 300, cpu: 1, limitMB: null, level: 'ok' });
    expect(normalizeMetrics(null)).toBe(null);
    expect(normalizeMetrics({ accounts: 3 }).accounts).toEqual({});
  });
  it('usageDescription diz o nível ou o limite', () => {
    expect(usageDescription({ ramMB: 900, cpu: 2, limitMB: 768, level: 'over' })).toBe('RAM 900 MB · CPU 2% (acima do limite de 768 MB)');
    expect(usageDescription({ ramMB: 400, cpu: 2, limitMB: 768, level: 'ok' })).toBe('RAM 400 MB · CPU 2% (limite 768 MB)');
    expect(usageDescription({ ramMB: 400, cpu: 2, limitMB: null, level: 'ok' })).toBe('RAM 400 MB · CPU 2% (sem limite de RAM)');
    expect(usageDescription(null)).toBe('');
  });
});

describe('accountPatch com limite de RAM', () => {
  const acc = { id: 'a', name: 'A', url: 'https://a.test/', color: 'blue', groupId: null, memLimitMB: null };
  const base = { name: 'A', url: acc.url, color: 'blue', groupId: null };
  it('sem o campo (undefined) não mexe no limite', () => {
    expect(accountPatch(acc, base)).toBe(null);
    expect(accountPatch({ ...acc, memLimitMB: 1024 }, base)).toBe(null);
  });
  it('define, troca e remove o limite', () => {
    expect(accountPatch(acc, { ...base, memLimitMB: 1024 })).toEqual({ id: 'a', memLimitMB: 1024 });
    expect(accountPatch({ ...acc, memLimitMB: 1024 }, { ...base, memLimitMB: 768 })).toEqual({ id: 'a', memLimitMB: 768 });
    expect(accountPatch({ ...acc, memLimitMB: 1024 }, { ...base, memLimitMB: null })).toEqual({ id: 'a', memLimitMB: null });
  });
  it('igual ao atual ou inválido → sem patch; conta antiga sem o campo conta como sem limite', () => {
    expect(accountPatch({ ...acc, memLimitMB: 1024 }, { ...base, memLimitMB: 1024 })).toBe(null);
    expect(accountPatch(acc, { ...base, memLimitMB: 100 })).toBe(null);
    expect(accountPatch(acc, { ...base, memLimitMB: '1024' })).toBe(null);
    const { memLimitMB: _omit, ...old } = acc;
    expect(accountPatch(old, { ...base, memLimitMB: null })).toBe(null);
  });
});
