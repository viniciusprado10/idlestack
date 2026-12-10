// Evo Assistente (extensoes/evo-assistente): lógica pura. Os arquivos são scripts clássicos de content script;
// aqui são carregados num contexto vm, como o navegador faz. Dados FICTÍCIOS criados para o teste.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const EXT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'extensoes', 'evo-assistente');
const ARQUIVOS = ['src/protocolo.js', 'src/logica/regras.js', 'src/logica/rota.js', 'src/logica/mercado.js', 'src/logica/estado.js'];

function carregar() {
  const ctx = vm.createContext({});
  for (const f of ARQUIVOS) vm.runInContext(fs.readFileSync(path.join(EXT, f), 'utf8'), ctx, { filename: f });
  return { P: ctx.EvoProtocolo, L: ctx.EvoLogica };
}
const { P, L } = carregar();
const json = (v) => JSON.parse(JSON.stringify(v)); // tira os protótipos do contexto vm

const TOKEN = 'TOKEN-FICTICIO-0123456789abcdef';
const loginOk = {
  session_token: TOKEN,
  player: {
    name: 'tamer_ficticio',
    email: 'nao@exemplo.invalid',
    zone_id: 'primary_village',
    party: {
      active_index: 0,
      members: [
        { species_name: 'Vacimon', level: 35, rarity: 'lendario', rarity_bonus: 1.225, base_roll: 0, prismatic: false, traits: [{ t: 'atk', v: 5 }, { t: 'hp', v: 2 }], max_hp: 900, atk: 120, def_: 80, spd: 30, xp: 10, xp_to_next: 100, segredo: 'x' },
        { species_name: 'Datamon', level: 12, rarity: 'comum', rarity_bonus: 1.02, max_hp: 100, atk: 10, def_: 8, spd: 5 },
      ],
    },
    storage: { max_slots: 30, slots: [{ species_name: 'Viramon', level: 50, rarity: 'epico', rarity_bonus: 1.18 }] },
    inventory: [{ item_id: 'meat', quantity: 3 }],
  },
  zone: { id: 'primary_village', safe: true },
  wilds: [],
};

describe('protocolo (Engine.IO/Socket.IO)', () => {
  it('decodifica 42[...] de eventos permitidos, com namespace e id de ack', () => {
    expect(json(P.decodificar('42["travel_denied",{"code":"x"}]'))).toEqual({ nome: 'travel_denied', dados: { code: 'x' } });
    expect(json(P.decodificar('42/jogo,17["travel_denied",{"code":"y"}]'))).toEqual({ nome: 'travel_denied', dados: { code: 'y' } });
  });

  it('ignora eventos fora da lista, outros tipos de pacote e JSON inválido', () => {
    expect(P.decodificar('42["attack_result",{"uid":1}]')).toBeNull();
    expect(P.decodificar('43["login_ok",{}]')).toBeNull();
    expect(P.decodificar('2')).toBeNull();
    expect(P.decodificar('0{"sid":"a"}')).toBeNull();
    expect(P.decodificar('42["login_ok",{')).toBeNull();
    expect(P.decodificar('42["login_ok"]junk')).toBeNull();
    expect(P.decodificar(42)).toBeNull();
  });

  it('separa pacotes do polling (\\x1e)', () => {
    expect(json(P.separarPacotes('2\x1e42["a",1]'))).toEqual(['2', '42["a",1]']);
  });

  it('login_ok saneado: sem token, sem nome/e-mail do jogador, sem inventário', () => {
    const ev = P.lerEvento(`42${JSON.stringify(['login_ok', loginOk])}`);
    const s = JSON.stringify(ev);
    expect(s).not.toContain(TOKEN);
    expect(s).not.toContain('tamer_ficticio');
    expect(s).not.toContain('nao@exemplo');
    expect(s).not.toContain('segredo');
    expect(s).not.toContain('meat');
    expect(ev.dados.zonaId).toBe('primary_village');
    expect(ev.dados.zonaSegura).toBe(true);
    expect(ev.dados.party.membros.map((d) => d.especie)).toEqual(['Vacimon', 'Datamon']);
    expect(ev.dados.party.membros[0]).toMatchObject({ nivel: 35, raridade: 'lendario', bonus: 1.225, def: 80, vel: 30 });
    expect(json(ev.dados.party.membros[0].tracos)).toEqual([{ t: 'atk', v: 5 }, { t: 'hp', v: 2 }]);
    expect(ev.dados.storage.slots[0].especie).toBe('Viramon');
  });

  it('market_results e wild_respawned saneados', () => {
    const m = P.sanitizar('market_results', { listings: [{ id: 7, kind: 'digimon', species: 'Viramon', level: 1, rarity: 'raro', rarity_bonus: 1.14, unit_price: 500, currency: 'bits', seller: 'alguem' }], total: 1 });
    expect(JSON.stringify(m)).not.toContain('alguem');
    expect(m.anuncios[0]).toMatchObject({ id: '7', tipo: 'digimon', especie: 'Viramon', preco: 500, moeda: 'bits' });
    expect(json(P.sanitizar('wild_respawned', { uid: 3, species: 'Virulo', level: 33, x: 1 }))).toEqual({ especie: 'Virulo', nivel: 33, atributo: null });
  });

  it('único quadro montado: change_zone com id validado', () => {
    expect(P.quadroMudarZona('caca_virulo')).toBe('42["change_zone",{"zone_id":"caca_virulo"}]');
    expect(() => P.quadroMudarZona('a"]; x')).toThrow();
    expect(() => P.quadroMudarZona('')).toThrow();
  });
});

describe('regras (wiki pública)', () => {
  const R = L.regras;
  it('triângulo Data > Vaccine > Virus > Data, ×1,5 / ×0,8', () => {
    expect(R.multiplicadorAtributo('Vaccine', 'Virus')).toBe(1.5);
    expect(R.multiplicadorAtributo('Virus', 'Data')).toBe(1.5);
    expect(R.multiplicadorAtributo('Data', 'Vaccine')).toBe(1.5);
    expect(R.multiplicadorAtributo('Vaccine', 'Data')).toBe(0.8);
    expect(R.multiplicadorAtributo('Vaccine', 'Vaccine')).toBe(1);
    expect(R.multiplicadorAtributo(null, 'Data')).toBe(1);
  });

  it('Power bate com os exemplos da wiki (Botamon 8, Agumon 154, WarGreymon 24.549, Omnimon 91.488)', () => {
    expect(R.power({ hpMax: 22, atk: 3, def: 2, vel: 3 })).toBe(8);
    expect(R.power({ hpMax: 200, atk: 34, def: 23, vel: 13 })).toBe(154);
    expect(R.power({ hpMax: 4417, atk: 752, def: 555, vel: 107 })).toBe(24549);
    expect(R.power({ hpMax: 10822, atk: 1734, def: 1379, vel: 229 })).toBe(91488);
    expect(R.power({ hpMax: 1, atk: 1 })).toBeNull();
  });

  it('perfeição e Nota batem com a wiki (Lendário 22,5% vira ~28,8%; máximos por qualidade)', () => {
    expect(R.rollPercentual({ bonus: 1.225 })).toBeCloseTo(22.5);
    expect(22.5 + R.perfeicao('lendario', 22.5)).toBeCloseTo(28.77, 1);
    expect(24.9 + R.perfeicao('lendario', 24.9)).toBeCloseTo(49.0, 0);
    // máximos: roll no teto + perfeição máxima + traços V
    expect(R.nota({ raridade: 'comum', bonus: 1.0499, tracos: [{ t: 'a', v: 5 }] }).total).toBeCloseTo(9.99, 2);
    expect(R.nota({ raridade: 'lendario', bonus: 1.2499, tracos: [1, 2, 3].map(() => ({ t: 'a', v: 5 })) }).total).toBeCloseTo(57.49, 2);
    expect(R.nota({ raridade: 'lendario', bonus: 1.2499, tracos: [1, 2, 3].map(() => ({ t: 'a', v: 5 })) }).letra).toBe('SSS');
    expect(R.nota({ raridade: 'comum', bonus: 1.02, tracos: [] }).letra).toBe('D');
    // base_roll tem prioridade (escada do Prismatic não entra)
    expect(R.rollPercentual({ bonus: 1.3, roll: 1.21 })).toBeCloseTo(21);
    expect(R.nota({ raridade: 'raro' })).toBeNull();
  });

  it('letras nos limites', () => {
    expect([4.99, 5, 14.99, 15, 25, 35, 45, 49.99, 50].map(R.letraNota)).toEqual(['D', 'C', 'C', 'B', 'A', 'S', 'SS', 'SS', 'SSS']);
  });

  it('XP: curva e marcos da wiki, teto no Lv 500 e queda por nível acima do mob', () => {
    expect(R.xpParaSubir(10)).toBe(630);
    expect(R.xpParaSubir(100)).toBe(39810);
    expect(R.xpAcumulado(10)).toBe(1944);
    expect(R.xpAcumulado(100)).toBe(1401917);
    expect(R.xpAcumulado(500)).toBe(128451786);
    expect(R.xpParaSubir(500)).toBe(0);
    expect(R.xpAte(10, 11, 30)).toBe(600);
    // tabela da wiki: +5 = 100%, +10 = 80%, +25 = 20%, +28 ou mais = 10%
    expect([0, 5, 10, 25, 28, 99].map((d) => Math.round(R.fatorXp(30 + d, 30) * 100))).toEqual([100, 100, 80, 20, 10, 10]);
  });

  it('elemento: só a chance de debuff (×1,5 / ×0,5), nos três ciclos da wiki', () => {
    expect(R.multiplicadorDebuff('Luz', 'Trevas')).toBe(1.5);
    expect(R.multiplicadorDebuff('Trevas', 'Luz')).toBe(0.5);
    expect(R.multiplicadorDebuff('Elétrico', 'Aço')).toBe(1.5);
    expect(R.multiplicadorDebuff('Fogo', 'Gelo')).toBe(1.5);
    expect(R.multiplicadorDebuff('Água', 'Fogo')).toBe(1.5);
    expect(R.multiplicadorDebuff('Terra', 'Vento')).toBe(1.5);
    expect(R.multiplicadorDebuff('Fogo', 'Luz')).toBe(1);
    expect(R.multiplicadorDebuff('Neutro', 'Luz')).toBe(1);
  });
});

describe('rota (ranqueamento)', () => {
  const zonas = [
    { id: 'caca_virulo', nome: 'Virulo', min: 30, max: 38, especies: ['Virulo'] },
    { id: 'caca_datulo', nome: 'Datulo', min: 30, max: 38, especies: ['Datulo'] },
    { id: 'area_alta', nome: 'Área Alta', min: 60, max: 80, especies: ['Virulo'] },
    { id: 'area_baixa', nome: 'Área Baixa', min: 1, max: 10, especies: ['Virulo'] },
    { id: 'vila', nome: 'Vila', min: null, max: null, especies: [], segura: true },
  ];
  const atributos = { Virulo: 'Virus', Datulo: 'Data' };

  it('Vaccine nível 35: vantagem e faixa certas primeiro, explica o porquê', () => {
    const r = json(L.rota.rankear({ nivel: 35, atributo: 'Vaccine' }, zonas, atributos, 33));
    expect(r.map((x) => x.id)).toEqual(['caca_virulo', 'caca_datulo', 'area_baixa', 'area_alta']);
    expect(r[0].motivo).toContain('Vaccine vs Virus ×1,5');
    expect(r[0].motivo).toContain('Lv 30–38');
    expect(r[1].motivo).toContain('×0,8');
    expect(r[2].motivo).toContain('XP reduzido');
    expect(r[3].bloqueada).toBe(true);
    expect(r[3].risco).toBe('alto');
    expect(r.find((x) => x.id === 'vila')).toBeUndefined();
  });

  it('Data nível 35: Datulo (igual) passa Virulo (desvantagem)', () => {
    const r = L.rota.rankear({ nivel: 35, atributo: 'Data' }, zonas, atributos, 35);
    expect(r[0].id).toBe('caca_datulo');
  });

  it('sem atributo conhecido: só o nível decide e o motivo diz o que falta', () => {
    const r = L.rota.rankear({ nivel: 35, atributo: null }, zonas, {}, null);
    expect(r[0].motivo).toContain('desconhecido');
    expect(r[0].pontos).toBe(r[1].pontos);
    expect(L.rota.rankear({ nivel: null }, zonas)).toEqual([]);
  });

  it('modo, elemento e XP: Pesadelo Lv 250–299 para um Lv 255; Lv 500 não recebe recomendação', () => {
    const cat = [
      { id: null, nome: 'Trevamon', modo: 'pesadelo', min: 250, max: 299, especies: ['Trevamon'] },
      { id: 'x_hard_pesadelo', nome: 'Fogamon', modo: 'pesadelo', min: 250, max: 299, especies: ['Fogamon'] },
      { id: null, nome: 'Virulo', modo: 'pesadelo', min: 250, max: 299, especies: ['Virulo'] },
      { id: null, nome: 'Velhomon', modo: 'hard', min: 140, max: 200, especies: ['Velhomon'] },
    ];
    const attrs = { Trevamon: 'Virus', Fogamon: 'Virus', Virulo: 'Data', Velhomon: 'Virus' };
    const elementos = { Trevamon: 'Trevas', Fogamon: 'Fogo', Virulo: 'Trevas', Velhomon: 'Trevas' };
    const r = json(L.rota.rankear({ nivel: 255, atributo: 'Vaccine', elemento: 'Luz' }, cat, attrs, 255, { elementos }));
    expect(r.map((x) => x.nome)).toEqual(['Trevamon', 'Fogamon', 'Virulo', 'Velhomon']);
    expect(r[0].motivo).toContain('Vaccine vs Virus ×1,5 · Luz vs Trevas: chance de debuff ×1,5 (não muda o dano) · Pesadelo Lv 250–299');
    expect(r[0].motivo).toContain('≈ 50 nível(is)');
    expect(r[0].id).toBeNull();
    expect(r[1].motivo).not.toContain('debuff');
    expect(r[3].motivo).toContain('XP reduzido');
    expect(L.rota.rankear({ nivel: 500, atributo: 'Vaccine' }, cat, attrs)).toEqual([]);
  });
});

describe('mercado (só leitura)', () => {
  const anuncios = [
    { id: '1', tipo: 'digimon', especie: 'A', raridade: 'lendario', bonus: 1.245, tracos: [{ t: 'x', v: 5 }], preco: 1000, moeda: 'bits' },
    { id: '2', tipo: 'digimon', especie: 'B', raridade: 'comum', bonus: 1.01, preco: 10, moeda: 'bits' },
    { id: '3', tipo: 'digimon', especie: 'C', raridade: 'lendario', bonus: 1.245, preco: 99999, moeda: 'bits' },
    { id: '4', tipo: 'item', item: 'meat', preco: 1, moeda: 'bits' },
  ];
  it('marca boa oferta por Nota mínima e preço máximo; item não tem Nota', () => {
    const r = L.mercado.avaliar(anuncios, { notaMinima: 'S', precoMaximo: 5000 });
    expect(r.map((x) => x.boa)).toEqual([true, false, false, false]);
    expect(r[0].nota.letra).toBe('SS');
    expect(r[0].motivos.join()).toContain('Nota SS');
    expect(r[3].nota).toBeNull();
  });
  it('critérios inválidos voltam ao padrão', () => {
    expect(json(L.mercado.validarCriterios({ notaMinima: 'Z', precoMaximo: -1, moeda: 'ouro' }))).toEqual({ notaMinima: 'A', precoMaximo: 0, moeda: 'bits', soPrismatic: false, especie: '' });
    expect(L.mercado.avaliar(anuncios, { notaMinima: 'S', moeda: 'cash' }).every((x) => !x.boa)).toBe(true);
  });
});

describe('estado', () => {
  const E = L.estado;
  const ev = (nome, payload) => P.lerEvento(`42${JSON.stringify([nome, payload])}`);

  it('login_ok + zone_changed + wild_respawned: lista, zona atual e zonas aprendidas', () => {
    let s = E.novoEstado();
    const a = ev('login_ok', loginOk);
    s = E.aplicarEvento(s, a.nome, a.dados);
    expect(E.listaDigimons(s).map((d) => d.chave)).toEqual(['party:0', 'party:1', 'storage:0']);
    expect(E.nivelMinimoParty(s)).toBe(12);
    const z = ev('zone_changed', { player: { zone_id: 'caca_virulo' }, wilds: [{ species: 'Virulo', level: 31 }, { species: 'Virulo', level: 36 }] });
    s = E.aplicarEvento(s, z.nome, z.dados);
    expect(s.zonaAtual).toBe('caca_virulo');
    expect(s.party.length).toBe(2); // zone_changed sem party não apaga a lista
    expect(json(s.zonas.caca_virulo)).toMatchObject({ min: 31, max: 36, especies: ['Virulo'], fonte: 'visita' });
    const w = ev('wild_respawned', { species: 'Outromon', level: 38 });
    s = E.aplicarEvento(s, w.nome, w.dados);
    expect(json(s.zonas.caca_virulo)).toMatchObject({ min: 31, max: 38, especies: ['Virulo', 'Outromon'] });
    expect(JSON.stringify(E.paraGuardar(s))).not.toContain(TOKEN);
  });

  it('linha da janela Caçadas: dedicada (espécie) x área; faixa da janela vale mais que a observada', () => {
    expect(json(E.lerLinhaCacada({ zonaId: 'caca_virulo', titulo: 'Virulo', onde: 'Floresta Teste · Lv 30-38' }))).toEqual({ id: 'caca_virulo', nome: 'Virulo', min: 30, max: 38, especies: ['Virulo'], fonte: 'cacadas', modo: 'normal' });
    expect(json(E.lerLinhaCacada({ zonaId: 'area_x', titulo: 'Área X', onde: 'Lv 21-40 · 👑 Chefe Lv.44' }))).toMatchObject({ especies: [], min: 21, max: 40 });
    expect(E.lerLinhaCacada({ zonaId: 'bad id!', titulo: 'x', onde: 'Lv 1-2' })).toBeNull();
    expect(E.lerLinhaCacada({ zonaId: 'ok', titulo: 'x', onde: 'sem faixa' })).toBeNull();
    let zonas = E.aprenderZona({}, E.lerLinhaCacada({ zonaId: 'caca_virulo', titulo: 'Virulo', onde: 'F · Lv 30-38' }));
    zonas = E.aprenderZona(zonas, { id: 'caca_virulo', especies: ['Virulo'], min: 33, max: 34, fonte: 'visita' });
    expect(json(zonas.caca_virulo)).toMatchObject({ min: 30, max: 38, fonte: 'cacadas', nome: 'Virulo' });
  });

  it('modo pelo id do mapa e catálogo: wiki + id aprendido viram uma linha só', () => {
    expect(['area_x', 'hunt_A_hard', 'hunt_A_hard_pesadelo', 'area_x_hard_inferno'].map(E.modoDaZona)).toEqual(['normal', 'hard', 'pesadelo', 'inferno']);
    expect(E.especieDaZona('hunt_V-mon(Veedramon)_hard_inferno')).toBe('V-mon(Veedramon)');
    const linha = json(E.lerLinhaCacada({ zonaId: 'hunt_Virulo_hard_pesadelo', titulo: 'Virulo', onde: 'Floresta · Lv 200-249' }));
    expect(linha).toMatchObject({ modo: 'pesadelo', min: 200, max: 249 });
    let s = { ...E.novoEstado(), zonas: E.aprenderZona({}, linha) };
    s.zonasWiki = [
      { nome: 'Virulo', modo: 'pesadelo', min: 200, max: 249, especies: ['Virulo'], confirmada: true },
      { nome: 'Virulo', modo: 'inferno', min: 350, max: 399, especies: ['Virulo'], confirmada: true },
    ];
    const cat = json(E.catalogo(s));
    expect(cat.map((z) => [z.modo, z.id])).toEqual([['pesadelo', 'hunt_Virulo_hard_pesadelo'], ['inferno', null]]);
    // persiste com o modo
    const s2 = E.restaurar(E.novoEstado(), JSON.parse(JSON.stringify(E.paraGuardar(s))));
    expect(s2.zonas.hunt_Virulo_hard_pesadelo.modo).toBe('pesadelo');
  });

  it('atributos: só Vaccine/Data/Virus; espécies sem atributo listadas', () => {
    let s = E.novoEstado();
    s = { ...s, zonas: E.aprenderZona({}, { id: 'z', especies: ['Virulo', 'Datulo'], min: 1, max: 2 }) };
    s = { ...s, atributos: E.aprenderAtributo(s.atributos, 'Virulo', 'Virus') };
    expect(E.aprenderAtributo(s.atributos, 'Datulo', 'Fogo')).toBe(s.atributos);
    expect(json(E.especiesSemAtributo(s))).toEqual(['Datulo']);
  });

  it('restaurar revalida o que veio do armazenamento e corta o registro', () => {
    const g = {
      zonas: { ok: { id: 'ok', min: 1, max: 5, especies: ['A'] }, ruim: { id: 'x y' } },
      atributos: { A: 'Data', B: 'Fogo' },
      log: [...Array(250)].map((_, i) => ({ quando: i, texto: `t${i}` })).concat([{ quando: 'x', texto: 1 }]),
      posicao: { x: 10, y: 20 },
      aba: 'hack',
      escolhido: { chave: 'party:0', especie: 'A' },
      token: TOKEN,
    };
    const s = E.restaurar(E.novoEstado(), g);
    expect(Object.keys(s.zonas)).toEqual(['ok']);
    expect(json(s.atributos)).toEqual({ A: 'Data' });
    expect(s.log.length).toBe(200);
    expect(s.aba).toBe('digimons');
    expect(JSON.stringify(E.paraGuardar(s))).not.toContain(TOKEN);
    expect(E.registrar(s, '').log.length).toBe(200);
  });
});
