// Evo Assistente: leitura da wiki pública do jogo (atributo, estágio e elemento). HTML FICTÍCIO no formato da wiki.
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const EXT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'extensoes', 'evo-assistente');
const ctx = vm.createContext({});
vm.runInContext(fs.readFileSync(path.join(EXT, 'src/logica/wiki.js'), 'utf8'), ctx);
const W = ctx.EvoLogica.wiki;
const json = (v) => JSON.parse(JSON.stringify(v));

const card = (nome, st, at, slug) =>
  `<div data-stage="${st}" data-attr="${at}" data-art="1" data-name="${nome}"><a class="card" href="/wiki/digimon/${slug}"><div>x</div></a></div>`;
const LISTA = `<div class="cardgrid">${card('Vacimon', 'Rookie', 'Vaccine', 'vacimon')}${card('Virulo', 'Rookie', 'Virus', 'virulo')}${card('Vacimon', 'Rookie', 'Vaccine', 'vacimon')}${card('Mal&lt;x', 'Baby', 'Data', 'mal')}${card('Ruim', 'Baby', 'Outro', 'Ruim/../x')}</div>`;
const DETALHE = '<h1>Vacimon</h1><div class="chips"><span class="chip chip-stage" data-k="Rookie">Rookie</span><span class="chip chip-attr" data-k="Vaccine"><i class="chip-ic" data-s="attr-Vaccine"></i>Vaccine</span><span class="chip chip-element" data-k="fire"><i class="chip-ic" data-s="element-fire"></i>Fogo</span></div>';

describe('wiki do jogo', () => {
  it('lista: nome, estágio, atributo e slug; ignora repetidos, nomes com < > e slugs inválidos', () => {
    expect(json(W.lerLista(LISTA))).toEqual([
      { nome: 'Vacimon', estagio: 'Rookie', atributo: 'Vaccine', slug: 'vacimon' },
      { nome: 'Virulo', estagio: 'Rookie', atributo: 'Virus', slug: 'virulo' },
    ]);
    expect(json(W.lerLista(null))).toEqual([]);
  });
  it('detalhe: estágio, atributo e elemento', () => {
    expect(json(W.lerDetalhe(DETALHE))).toEqual({ estagio: 'Rookie', atributo: 'Vaccine', elemento: 'Fogo', cacada: null });
    const onde = '<section class="wsec"><h2>Onde encontrar</h2><p>Caçada dedicada: “Caçada: Vacimon”, ancorada em Floresta Teste. Selvagens na faixa Nv. 25–40.</p></section>';
    expect(json(W.lerDetalhe(DETALHE + onde).cacada)).toEqual({ tem: true, min: 25, max: 40 });
    expect(json(W.lerDetalhe(DETALHE + '<h2>Onde encontrar</h2><p>Só por evolução.</p></section>').cacada)).toEqual({ tem: false });
    expect(W.lerDetalhe('<p>nada</p>')).toBeNull();
  });
  it('cache: junta lista e detalhe, revalida o que volta do armazenamento e só pede o que falta', () => {
    let c = W.juntarLista(W.cacheVazio(), W.lerLista(LISTA), 1000);
    expect(json(W.faltamDetalhes(c, ['Vacimon', 'Inexistente'], 1000 + 4000e3))).toEqual(['Vacimon']);
    c = W.juntarDetalhe(c, 'Vacimon', W.lerDetalhe(DETALHE), 2000);
    expect(c.especies.Vacimon.elemento).toBe('Fogo');
    expect(json(W.faltamDetalhes(c, ['Vacimon'], 3000))).toEqual([]);
    const r = W.restaurarCache({ listaEm: 5, especies: { Vacimon: { atributo: 'Hacker', slug: '../x', elemento: '<b>' }, '<x>': {} } });
    expect(json(r)).toEqual({ listaEm: 5, sistema: null, sistemaEm: 0, especies: { Vacimon: { estagio: null, atributo: null, slug: null, elemento: null, detalheEm: 0 } } });
  });

  // página de regras das caçadas, FICTÍCIA no formato da wiki (tabelas .tbl)
  const tbl = (cab, linhas) => `<table class="tbl"><thead><tr>${cab.map((c) => `<th>${c}</th>`).join('')}</tr></thead><tbody>${linhas.map((l) => `<tr>${l.map((c) => `<td>${c}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  const SISTEMA =
    tbl(['Zona', 'Faixa de nível', 'Boss', 'Hard'], [['Vila', '— (cidade segura)', '—', '—'], ['Área Teste', '21–40', '<a href="/wiki/digimon/x">Chefemon</a> (Lv.44)', '—'], ['Torre — Andar 1', '9–9', '—', 'sim']]) +
    tbl(['Estágio', 'Bloco de nível'], [['Rookie', '21–40'], ['Champion', '41–60']]) +
    tbl(['Área', 'Difícil', 'Pesadelo', 'Inferno'], [['Área Teste', '121–130', '230–244', '380–394']]) +
    tbl(['Estágio', 'Difícil', 'Pesadelo', 'Inferno'], [['Champion', '120–200', '200–249', '350–399']]);

  it('regras das caçadas: blocos por estágio, faixas por modo e áreas com chefe; catálogo gerado sem ids', () => {
    const sis = W.lerCacadas(SISTEMA);
    expect(json(sis)).toEqual({
      estagios: { Rookie: [21, 40], Champion: [41, 60] },
      cacadas: { hard: { Champion: [120, 200] }, pesadelo: { Champion: [200, 249] }, inferno: { Champion: [350, 399] } },
      areas: [{ nome: 'Área Teste', boss: 'Chefemon', faixas: { normal: [21, 40], hard: [121, 130], pesadelo: [230, 244], inferno: [380, 394] } }],
    });
    expect(W.lerCacadas('<p>nada</p>')).toBeNull();
    let c = W.juntarLista(W.cacheVazio(), [
      { nome: 'Rooki', estagio: 'Rookie', atributo: 'Data', slug: 'rooki' },
      { nome: 'Campeao', estagio: 'Champion', atributo: 'Virus', slug: 'campeao' },
      { nome: 'Fusao', estagio: 'Champion', atributo: 'Virus', slug: 'fusao' },
    ]);
    c = W.juntarCacadas(c, sis, 10);
    c = W.juntarDetalhe(c, 'Rooki', { cacada: { tem: true, min: 25, max: 40 } });
    c = W.juntarDetalhe(c, 'Fusao', { cacada: { tem: false } });
    const z = json(W.zonasDaWiki(c)).map((x) => `${x.modo}:${x.nome}:${x.min}-${x.max}:${x.confirmada}`);
    expect(z).toEqual([
      'normal:Rooki:25-40:true',
      'normal:Campeao:41-60:false',
      'hard:Campeao:120-200:false',
      'pesadelo:Campeao:200-249:false',
      'inferno:Campeao:350-399:false',
      'normal:Área Teste:21-40:true',
      'hard:Área Teste:121-130:true',
      'pesadelo:Área Teste:230-244:true',
      'inferno:Área Teste:380-394:true',
    ]);
    expect(json(W.candidatas(c, 230))).toEqual(['Campeao']);
    // volta do armazenamento igual, e lixo é descartado
    expect(json(W.restaurarCache(json(c)).sistema)).toEqual(json(sis));
    expect(W.restaurarCache({ sistema: { estagios: { Rookie: [40, 1] }, areas: [{ nome: '<x>' }] } }).sistema).toBeNull();
  });
});
