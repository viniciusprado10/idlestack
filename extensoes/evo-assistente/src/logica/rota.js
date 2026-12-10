// Evo Assistente: ranqueamento de caçadas/zonas para upar UM Digimon. Heurística própria, explicada no motivo.
// Entradas: catálogo gerado pelas regras da wiki pública (cache local) unido ao que o próprio cliente mostrou
// (zonas aprendidas na janela Caçadas e nas zonas visitadas). Nada de tabela do jogo embutida.
(function (raiz) {
  'use strict';

  const R = () => raiz.EvoLogica.regras;
  const FOLGA_ABAIXO = 5; // até 5 níveis abaixo do Digimon o XP é cheio (wiki "XP e níveis")
  const FOLGA_ACIMA = 2; // mobs até 2 níveis acima: risco baixo

  const virgula = (n) => String(Math.round(n * 100) / 100).replace('.', ',');

  /** Ajuste por nível (0..1), risco e texto, para um Digimon de nível L numa zona [min, max]. */
  function ajusteNivel(L, min, max) {
    const baixo = L - FOLGA_ABAIXO;
    const alto = L + FOLGA_ACIMA;
    if (max < baixo) {
      const f = R().fatorXp(L, max);
      return { ajuste: f, risco: 'baixo', texto: `XP reduzido a ${Math.round(f * 100)}% (mobs até Lv ${max})` };
    }
    if (min > alto) {
      const excesso = min - alto;
      return { ajuste: Math.max(0.05, 1 - 0.15 * excesso), risco: 'alto', texto: `arriscado: mobs a partir de Lv ${min}` };
    }
    const topo = Math.min(max, alto);
    const ajuste = 0.85 + (0.15 * (topo - baixo)) / (alto - baixo);
    const risco = max > alto ? 'medio' : 'baixo';
    return { ajuste, risco, texto: risco === 'medio' ? `XP cheio; parte dos mobs acima de Lv ${alto}` : 'XP cheio, risco baixo' };
  }

  /** Multiplicador médio de atributo contra as espécies conhecidas da zona + texto do porquê. */
  function ajusteAtributo(meu, especies, atributos) {
    const conhecidas = especies.filter((e) => atributos[e]);
    if (!meu) return { mult: 1, texto: 'atributo do seu Digimon desconhecido', conhecidas: conhecidas.length };
    if (conhecidas.length === 0) return { mult: 1, texto: 'atributo dos selvagens desconhecido', conhecidas: 0 };
    const porAtributo = new Map();
    for (const e of conhecidas) porAtributo.set(atributos[e], (porAtributo.get(atributos[e]) ?? 0) + 1);
    let soma = 0;
    const partes = [];
    for (const [attr, n] of porAtributo) {
      const m = R().multiplicadorAtributo(meu, attr);
      soma += m * n;
      partes.push(`${meu} vs ${attr} ×${virgula(m)}${porAtributo.size > 1 || n > 1 ? ` (${n})` : ''}`);
    }
    const faltam = especies.length - conhecidas.length;
    if (faltam > 0) partes.push(`${faltam} espécie(s) sem atributo`);
    return { mult: soma / conhecidas.length, texto: partes.join(', '), conhecidas: conhecidas.length };
  }

  /**
   * Multiplicador médio da CHANCE de debuff do elemento do seu Digimon contra as espécies da zona. O elemento não
   * muda o dano (wiki "Atributos"); só entra no texto quando há vantagem ou desvantagem.
   */
  function ajusteElemento(meu, especies, elementos) {
    const conhecidas = especies.filter((e) => elementos[e]);
    if (!meu || !conhecidas.length) return { mult: 1, texto: null };
    const porElemento = new Map();
    for (const e of conhecidas) porElemento.set(elementos[e], (porElemento.get(elementos[e]) ?? 0) + 1);
    let soma = 0;
    const partes = [];
    for (const [el, n] of porElemento) {
      const m = R().multiplicadorDebuff(meu, el);
      soma += m * n;
      if (m !== 1) partes.push(`${meu} vs ${el}: chance de debuff ×${virgula(m)}`);
    }
    return { mult: soma / conhecidas.length, texto: partes.length ? `${partes.join(', ')} (não muda o dano)` : null };
  }

  const milhar = (n) => String(Math.round(n)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');

  /** "≈ N níveis (X XP) até sair da faixa": até o seu nível passar 5 acima do mob mais alto (XP cheio). */
  function ateSairDaFaixa(L, max, xpAtual) {
    const sai = Math.min(R().NIVEL_MAX, max + 6);
    if (sai <= L) return null;
    return { niveis: sai - L, xp: R().xpAte(L, sai, xpAtual), texto: `≈ ${sai - L} nível(is) (${milhar(R().xpAte(L, sai, xpAtual))} XP) até sair da faixa` };
  }

  /**
   * @param {{nivel:number, atributo:string|null, elemento?:string|null, xp?:number}} digimon
   * @param {Array<{id:string|null,nome,min,max,especies,segura,modo?,confirmada?,area?}>} zonas
   * @param {Record<string,string>} atributos espécie -> Vaccine|Data|Virus
   * @param {number|null} nivelMinParty nível do mais fraco da party (o jogo exige para entrar)
   * @param {{elementos?:Record<string,string>}} [opcoes]
   * Ordem: cabe no nível (XP cheio e sem risco alto) > vantagem de atributo > vantagem de elemento (debuff) >
   * XP (prêmio do modo × fator de nível) > id conhecido > mobs mais altos.
   */
  function rankear(digimon, zonas, atributos = {}, nivelMinParty = null, opcoes = {}) {
    const L = digimon?.nivel;
    if (!Number.isInteger(L) || L < 1 || L >= R().NIVEL_MAX) return [];
    const elementos = opcoes.elementos ?? {};
    const out = [];
    for (const z of zonas ?? []) {
      if (!z || z.segura || !Number.isInteger(z.min) || !Number.isInteger(z.max) || z.max < z.min) continue;
      const especies = Array.isArray(z.especies) ? z.especies : [];
      const modo = R().MODOS[z.modo] ? z.modo : 'normal';
      const M = R().MODOS[modo];
      const nv = ajusteNivel(L, z.min, z.max);
      const at = ajusteAtributo(digimon.atributo ?? null, especies, atributos);
      const el = ajusteElemento(digimon.elemento ?? null, especies, elementos);
      const bloqueada = Number.isInteger(nivelMinParty) && nivelMinParty < z.min;
      const faixa = nv.risco === 'alto' ? 0 : nv.ajuste >= 0.85 ? 2 : 1;
      const xpRel = nv.ajuste * M.premio;
      const saida = nv.risco === 'alto' ? null : ateSairDaFaixa(L, z.max, digimon.xp);
      const partes = [at.texto];
      if (el.texto) partes.push(el.texto);
      partes.push(`${modo === 'normal' ? '' : `${M.nome} `}Lv ${z.min}–${z.max}`, nv.texto);
      if (modo !== 'normal') partes.push(`inimigos ×${M.forca} HP/ATQ/DEF, XP ×${virgula(M.premio)}`);
      if (saida) partes.push(saida.texto);
      if (z.area && z.boss) partes.push(`chefe ${z.boss}`);
      if (z.confirmada === false) partes.push('faixa estimada pelo estágio (lendo a ficha na wiki)');
      if (bloqueada) partes.push(`bloqueada: a party precisa de Lv ${z.min} (o mais fraco está em ${nivelMinParty})`);
      out.push({
        id: z.id ?? null,
        chave: `${modo}|${z.nome || z.id}`,
        nome: z.nome || z.id,
        modo,
        min: z.min,
        max: z.max,
        pontos: bloqueada ? 0 : Math.round(nv.ajuste * at.mult * 1000) / 1000,
        mult: at.mult,
        multElemento: el.mult,
        faixa,
        xpRel,
        risco: nv.risco,
        bloqueada,
        niveisNaFaixa: saida?.niveis ?? 0,
        motivo: partes.join(' · '),
      });
    }
    out.sort(
      (a, b) =>
        Number(a.bloqueada) - Number(b.bloqueada) ||
        b.faixa - a.faixa ||
        b.mult - a.mult ||
        b.multElemento - a.multElemento ||
        b.xpRel - a.xpRel ||
        Number(Boolean(b.id)) - Number(Boolean(a.id)) ||
        b.max - a.max ||
        a.chave.localeCompare(b.chave),
    );
    return out;
  }

  raiz.EvoLogica = raiz.EvoLogica ?? {};
  raiz.EvoLogica.rota = Object.freeze({ rankear, ajusteNivel, ajusteAtributo, ajusteElemento, ateSairDaFaixa });
})(globalThis);
