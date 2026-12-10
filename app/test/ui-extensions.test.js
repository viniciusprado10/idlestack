import { describe, it, expect } from 'vitest';
import { blockChoices, extensionButtons, parseHostInput, reloadNotice, reportLines, shortLabel } from '../src/shared/extensions-ui.js';

const A = 'a1';
const B = 'b1';

describe('UI de extensões (lógica pura)', () => {
  it('botões da célula: só extensões ligadas na conta e com página', () => {
    const config = {
      extensions: [
        { id: 'x', name: 'Rotom Sniper - Assistente', enabledAccounts: [A] },
        { id: 'y', name: '/hunt', enabledAccounts: [A, B] },
        { id: 'z', name: 'Outra', enabledAccounts: [B] },
      ],
    };
    const info = { x: { page: 'cockpit.html', shortName: 'Rotom Sniper', actionTitle: 'Rotom Sniper (Cockpit)' }, y: { page: null }, z: { page: 'p.html' } };
    expect(extensionButtons(config, info, A)).toEqual([{ id: 'x', label: 'Rotom Sniper', title: 'Rotom Sniper (Cockpit)' }]);
    expect(extensionButtons(config, info, B)).toEqual([{ id: 'z', label: 'Outra', title: 'Abrir Outra' }]);
    expect(extensionButtons({}, undefined, A)).toEqual([]);
    expect(shortLabel('Um nome muito comprido demais')).toBe('Um nome muito…');
  });

  it('escolhas de bloqueio: sugeridos marcados na instalação; depois vale o que está salvo', () => {
    expect(blockChoices({ suggested: ['api.hunt-medidas.workers.dev'], offered: ['pokeidleguide.io'] })).toEqual([
      { host: 'api.hunt-medidas.workers.dev', checked: true, suggested: true },
      { host: 'pokeidleguide.io', checked: false, suggested: false },
    ]);
    expect(blockChoices({ suggested: ['a.dev'], offered: ['b.dev'], current: ['b.dev'] })).toEqual([
      { host: 'a.dev', checked: false, suggested: true },
      { host: 'b.dev', checked: true, suggested: false },
    ]);
  });

  it('host digitado: aceita URL colada, recusa IP e lixo', () => {
    expect(parseHostInput(' https://API.Exemplo.dev/x?y ')).toBe('api.exemplo.dev');
    expect(parseHostInput('exemplo.com.')).toBe('exemplo.com');
    expect(parseHostInput('1.2.3.4')).toBeNull();
    expect(parseHostInput('nada')).toBeNull();
    expect(parseHostInput('a b.com')).toBeNull();
  });

  it('relatório e aviso de recarga', () => {
    expect(reportLines({}).permissions).toEqual(['nenhuma']);
    const accs = [{ id: A, name: 'Conta A' }, { id: B, name: 'Conta B' }];
    expect(reloadNotice([A], accs)).toBe('A página de "Conta A" foi recarregada para aplicar.');
    expect(reloadNotice([A, B], accs)).toMatch(/"Conta A", "Conta B" foram recarregadas/);
    expect(reloadNotice([], accs)).toMatch(/próxima vez/);
  });
});
