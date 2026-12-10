// Evo Assistente: avaliador de mercado SÓ DE LEITURA. Anota os anúncios que o próprio usuário buscou
// (market_results) com Nota e Power e marca as boas ofertas pelos critérios dele. Nunca compra nem busca.
(function (raiz) {
  'use strict';

  const R = () => raiz.EvoLogica.regras;

  const PADRAO = Object.freeze({ notaMinima: 'A', precoMaximo: 0, moeda: 'bits', soPrismatic: false, especie: '' });

  /** Critérios saneados (o que vem do painel ou do armazenamento). */
  function validarCriterios(c) {
    const o = c && typeof c === 'object' ? c : {};
    const nota = R().ORDEM_NOTAS.includes(o.notaMinima) ? o.notaMinima : PADRAO.notaMinima;
    const preco = typeof o.precoMaximo === 'number' && Number.isFinite(o.precoMaximo) && o.precoMaximo >= 0 ? Math.floor(o.precoMaximo) : 0;
    const moeda = ['bits', 'cash', 'qualquer'].includes(o.moeda) ? o.moeda : PADRAO.moeda;
    const especie = typeof o.especie === 'string' ? o.especie.trim().slice(0, 48) : '';
    return { notaMinima: nota, precoMaximo: preco, moeda, soPrismatic: o.soPrismatic === true, especie };
  }

  /** Cada anúncio ganha {nota, power, boa, motivos}. */
  function avaliar(anuncios, criterios) {
    const c = validarCriterios(criterios);
    return (Array.isArray(anuncios) ? anuncios : []).map((a) => {
      const digimon = a?.tipo === 'digimon' || (!a?.tipo && a?.especie);
      const n = digimon ? R().nota(a) : null;
      const p = digimon ? R().power(a) : null;
      const motivos = [];
      let boa = digimon && n !== null;
      if (boa && R().compararNotas(n.letra, c.notaMinima) < 0) boa = false;
      else if (n) motivos.push(`Nota ${n.letra} (${String(n.total).replace('.', ',')}%)`);
      if (boa && c.moeda !== 'qualquer' && a.moeda !== c.moeda) boa = false;
      if (boa && c.precoMaximo > 0) {
        if (typeof a.preco !== 'number' || a.preco > c.precoMaximo) boa = false;
        else motivos.push(`preço ${a.preco} ≤ ${c.precoMaximo}`);
      }
      if (boa && c.soPrismatic && !a.prismatic) boa = false;
      if (boa && c.especie && (a.especie ?? '').toLowerCase() !== c.especie.toLowerCase()) boa = false;
      return { ...a, nota: n, power: p, boa: Boolean(boa), motivos: boa ? motivos : [] };
    });
  }

  raiz.EvoLogica = raiz.EvoLogica ?? {};
  raiz.EvoLogica.mercado = Object.freeze({ PADRAO, validarCriterios, avaliar });
})(globalThis);
