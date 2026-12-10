import { describe, it, expect } from 'vitest';
import { COLORS } from '../src/main/config.js';
import {
  ACCOUNT_COLORS,
  COLOR_LABELS,
  AUDIO_MODES,
  clampZoom,
  stepZoom,
  canStepZoom,
  zoomLabel,
  normalizeGroupId,
  effectiveViewGroup,
  gridAccounts,
  visibleAccounts,
  groupSections,
  cleanGroupName,
  applyMove,
  dropPlan,
  groupDropPlan,
  keyboardMovePlan,
  accountPatch,
  defaultColor,
} from '../src/shared/ui-logic.js';

const G1 = '11111111-1111-4111-8111-111111111111';
const G2 = '22222222-2222-4222-8222-222222222222';
const acc = (id, extra = {}) => ({ id, name: id.toUpperCase(), url: `https://${id}.test/`, groupId: null, running: true, muted: false, fit: true, zoom: 1, color: 'blue', ...extra });

function sample(extra = {}) {
  return {
    layout: 'grid',
    focusedId: null,
    viewGroupId: null,
    groups: [{ id: G1, name: 'Principais', collapsed: false }, { id: G2, name: 'Alts', collapsed: true }],
    accounts: [
      acc('a', { groupId: G1 }),
      acc('b', { groupId: null }),
      acc('c', { groupId: G2 }),
      acc('d', { groupId: G1, running: false }),
      acc('e', { groupId: G1 }),
      acc('f', { groupId: 'grupo-que-sumiu' }),
    ],
    ...extra,
  };
}
const ids = (list) => list.map((a) => a.id);

describe('constantes', () => {
  it('cores iguais às do main, na mesma ordem, todas com rótulo', () => {
    expect(ACCOUNT_COLORS).toEqual(COLORS);
    for (const c of ACCOUNT_COLORS) expect(COLOR_LABELS[c]).toBeTruthy();
  });
  it('modos de som do contrato', () => {
    expect(AUDIO_MODES.map((m) => m.value)).toEqual(['focused', 'all', 'none']);
    expect(AUDIO_MODES.map((m) => m.label)).toEqual(['Som: conta em foco', 'Som: todas', 'Som: nenhuma']);
  });
  it('defaultColor segue índice módulo 8', () => {
    expect(defaultColor(0)).toBe('slate');
    expect(defaultColor(7)).toBe('purple');
    expect(defaultColor(9)).toBe('red');
  });
});

describe('zoom', () => {
  it('clampZoom limita 0,25–3 e trata inválidos', () => {
    expect(clampZoom(0.1)).toBe(0.25);
    expect(clampZoom(5)).toBe(3);
    expect(clampZoom(1.234)).toBe(1.23);
    expect(clampZoom(NaN)).toBe(1);
    expect(clampZoom(undefined)).toBe(1);
  });
  it('stepZoom anda 0,1 sem erro de ponto flutuante', () => {
    expect(stepZoom(1, 1)).toBe(1.1);
    expect(stepZoom(1, -1)).toBe(0.9);
    expect(stepZoom(1.1, 1)).toBe(1.2);
    expect(stepZoom(0.7, -1)).toBe(0.6);
    let z = 1;
    for (let i = 0; i < 5; i++) z = stepZoom(z, 1);
    expect(z).toBe(1.5);
  });
  it('stepZoom encaixa na grade de 0,1', () => {
    expect(stepZoom(0.53, 1)).toBe(0.6);
    expect(stepZoom(0.53, -1)).toBe(0.5);
    expect(stepZoom(0.25, 1)).toBe(0.3);
  });
  it('stepZoom respeita os limites', () => {
    expect(stepZoom(0.3, -1)).toBe(0.25);
    expect(stepZoom(0.25, -1)).toBe(0.25);
    expect(stepZoom(2.95, 1)).toBe(3);
    expect(stepZoom(3, 1)).toBe(3);
  });
  it('canStepZoom', () => {
    expect(canStepZoom(0.25, -1)).toBe(false);
    expect(canStepZoom(0.25, 1)).toBe(true);
    expect(canStepZoom(3, 1)).toBe(false);
    expect(canStepZoom(3, -1)).toBe(true);
  });
  it('zoomLabel mostra auto com ajuste e % sem', () => {
    expect(zoomLabel({ fit: true, zoom: 1.5 })).toBe('auto');
    expect(zoomLabel({ fit: false, zoom: 1.5 })).toBe('150%');
    expect(zoomLabel({ fit: false, zoom: 0.25 })).toBe('25%');
    expect(zoomLabel({ fit: false })).toBe('100%');
    expect(zoomLabel(null)).toBe('');
  });
});

describe('grupos e visibilidade', () => {
  it('normalizeGroupId e effectiveViewGroup ignoram grupos inexistentes', () => {
    const c = sample();
    expect(normalizeGroupId(G1, c.groups)).toBe(G1);
    expect(normalizeGroupId('x', c.groups)).toBe(null);
    expect(normalizeGroupId(undefined, c.groups)).toBe(null);
    expect(effectiveViewGroup(sample({ viewGroupId: G2 }))).toBe(G2);
    expect(effectiveViewGroup(sample({ viewGroupId: 'sumiu' }))).toBe(null);
    expect(effectiveViewGroup({})).toBe(null);
  });
  it('grade: só ligadas, filtradas pelo grupo exibido', () => {
    expect(ids(gridAccounts(sample()))).toEqual(['a', 'b', 'c', 'e', 'f']);
    expect(ids(gridAccounts(sample({ viewGroupId: G1 })))).toEqual(['a', 'e']);
    expect(ids(gridAccounts(sample({ viewGroupId: G2 })))).toEqual(['c']);
    expect(ids(gridAccounts(sample({ viewGroupId: 'sumiu' })))).toEqual(['a', 'b', 'c', 'e', 'f']);
    expect(gridAccounts({})).toEqual([]);
  });
  it('foco: a conta em foco ligada, mesmo fora do grupo', () => {
    expect(ids(visibleAccounts(sample({ layout: 'focus', focusedId: 'c', viewGroupId: G1 })))).toEqual(['c']);
  });
  it('foco: sem foco válido cai na primeira da grade e depois na primeira ligada', () => {
    expect(ids(visibleAccounts(sample({ layout: 'focus', focusedId: 'd', viewGroupId: G2 })))).toEqual(['c']);
    expect(ids(visibleAccounts(sample({ layout: 'focus', focusedId: null })))).toEqual(['a']);
    const none = sample({ layout: 'focus' });
    none.accounts.forEach((a) => (a.running = false));
    expect(visibleAccounts(none)).toEqual([]);
  });
  it('groupSections: grupos na ordem, "Sem grupo" no fim, órfãs em "Sem grupo"', () => {
    const s = groupSections(sample());
    expect(s.map((x) => x.id)).toEqual([G1, G2, null]);
    expect(s.map((x) => x.name)).toEqual(['Principais', 'Alts', 'Sem grupo']);
    expect(s.map((x) => ids(x.accounts))).toEqual([['a', 'd', 'e'], ['c'], ['b', 'f']]);
    expect(s[1].collapsed).toBe(true);
  });
  it('groupSections sem grupos: só "Sem grupo"', () => {
    const s = groupSections({ accounts: [acc('a'), acc('b')] });
    expect(s).toHaveLength(1);
    expect(ids(s[0].accounts)).toEqual(['a', 'b']);
  });
  it('cleanGroupName', () => {
    expect(cleanGroupName('  Alts  ')).toBe('Alts');
    expect(cleanGroupName('a\u0000b\nc')).toBe('abc');
    expect(cleanGroupName('x'.repeat(50))).toHaveLength(30);
    expect(cleanGroupName('   ')).toBe('');
    expect(cleanGroupName(null)).toBe('');
  });
});

describe('reordenação', () => {
  it('applyMove simula accounts:move', () => {
    const list = ['a', 'b', 'c', 'd'].map((id) => acc(id));
    expect(ids(applyMove(list, 'a', 2))).toEqual(['b', 'c', 'a', 'd']);
    expect(ids(applyMove(list, 'd', 0))).toEqual(['d', 'a', 'b', 'c']);
    expect(ids(applyMove(list, 'b', 99))).toEqual(['a', 'c', 'd', 'b']);
    expect(ids(list)).toEqual(['a', 'b', 'c', 'd']); // não altera a entrada
  });

  const flat = () => ({ groups: [], accounts: ['a', 'b', 'c', 'd'].map((id) => acc(id)) });
  const run = (config, dragId, targetId, after) => {
    const plan = dropPlan(config, dragId, targetId, after);
    return plan?.index == null ? ids(config.accounts) : ids(applyMove(config.accounts, dragId, plan.index));
  };

  it('dropPlan: soltar antes/depois de outra conta dá a ordem esperada', () => {
    expect(run(flat(), 'a', 'c', false)).toEqual(['b', 'a', 'c', 'd']);
    expect(run(flat(), 'a', 'c', true)).toEqual(['b', 'c', 'a', 'd']);
    expect(run(flat(), 'd', 'a', false)).toEqual(['d', 'a', 'b', 'c']);
    expect(run(flat(), 'd', 'b', true)).toEqual(['a', 'b', 'd', 'c']);
    expect(run(flat(), 'a', 'd', true)).toEqual(['b', 'c', 'd', 'a']);
  });
  it('dropPlan: índice sempre dentro de 0..total-1', () => {
    const c = flat();
    for (const d of ['a', 'b', 'c', 'd']) {
      for (const t of ['a', 'b', 'c', 'd']) {
        for (const after of [false, true]) {
          const plan = dropPlan(c, d, t, after);
          if (plan?.index != null) {
            expect(plan.index).toBeGreaterThanOrEqual(0);
            expect(plan.index).toBeLessThan(c.accounts.length);
          }
        }
      }
    }
  });
  it('dropPlan: sem mudança de posição → index null', () => {
    expect(dropPlan(flat(), 'a', 'b', false)).toEqual({ index: null, groupId: undefined });
    expect(dropPlan(flat(), 'b', 'a', true)).toEqual({ index: null, groupId: undefined });
  });
  it('dropPlan: mesma conta ou id desconhecido → null', () => {
    expect(dropPlan(flat(), 'a', 'a', true)).toBe(null);
    expect(dropPlan(flat(), 'x', 'a', true)).toBe(null);
    expect(dropPlan(flat(), 'a', 'x', true)).toBe(null);
  });
  it('dropPlan: soltar sobre conta de outro grupo também muda o grupo', () => {
    const c = sample();
    expect(dropPlan(c, 'b', 'a', true)).toEqual({ index: null, groupId: G1 }); // b já fica logo depois de a
    expect(dropPlan(c, 'c', 'a', false)).toEqual({ index: 0, groupId: G1 });
    expect(dropPlan(c, 'a', 'b', true)).toEqual({ index: 1, groupId: null });
    // grupo órfão conta como "Sem grupo"
    expect(dropPlan(c, 'f', 'b', true).groupId).toBe(undefined);
  });
  it('groupDropPlan: soltar no título do grupo', () => {
    const c = sample();
    expect(groupDropPlan(c, 'b', G1)).toBe(G1);
    expect(groupDropPlan(c, 'a', G1)).toBe(undefined);
    expect(groupDropPlan(c, 'a', null)).toBe(null);
    expect(groupDropPlan(c, 'f', null)).toBe(undefined);
    expect(groupDropPlan(c, 'b', 'sumiu')).toBe(undefined);
    expect(groupDropPlan(c, 'x', G1)).toBe(undefined);
  });
  it('keyboardMovePlan troca com a vizinha da mesma seção', () => {
    const c = sample();
    // seção G1 = a, d, e (índices 0, 3, 4)
    expect(keyboardMovePlan(c, 'a', 1)).toEqual({ index: 3, groupId: undefined });
    expect(ids(applyMove(c.accounts, 'a', 3))).toEqual(['b', 'c', 'd', 'a', 'e', 'f']);
    expect(keyboardMovePlan(c, 'e', -1)).toEqual({ index: 3, groupId: undefined });
    expect(keyboardMovePlan(c, 'a', -1)).toBe(null);
    expect(keyboardMovePlan(c, 'e', 1)).toBe(null);
    expect(keyboardMovePlan(c, 'x', 1)).toBe(null);
  });
});

describe('accountPatch', () => {
  const groups = [{ id: G1, name: 'Principais' }];
  const a = acc('a', { groupId: null, color: 'blue' });
  it('sem mudanças → null', () => {
    expect(accountPatch(a, { name: 'A', url: a.url, color: 'blue', groupId: '' }, groups)).toBe(null);
  });
  it('só os campos alterados', () => {
    expect(accountPatch(a, { name: ' Nova ', url: a.url, color: 'red', groupId: G1 }, groups)).toEqual({
      id: 'a', name: 'Nova', color: 'red', groupId: G1,
    });
    expect(accountPatch(a, { name: 'A', url: 'https://outro.test/', color: 'blue', groupId: null }, groups)).toEqual({
      id: 'a', url: 'https://outro.test/',
    });
  });
  it('tirar do grupo manda groupId null; grupo desconhecido vira null', () => {
    const inG = { ...a, groupId: G1 };
    expect(accountPatch(inG, { name: 'A', url: a.url, color: 'blue', groupId: '' }, groups)).toEqual({ id: 'a', groupId: null });
    expect(accountPatch(a, { name: 'A', url: a.url, color: 'blue', groupId: 'sumiu' }, groups)).toBe(null);
  });
  it('nome vazio e cor inválida são ignorados', () => {
    expect(accountPatch(a, { name: '  ', url: '', color: 'pink', groupId: null }, groups)).toBe(null);
  });
  it('nova conta: só cor e grupo', () => {
    expect(accountPatch({ ...a, color: 'slate' }, { color: 'green', groupId: G1 }, groups)).toEqual({ id: 'a', color: 'green', groupId: G1 });
  });
});
