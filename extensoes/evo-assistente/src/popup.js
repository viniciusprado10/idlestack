// Evo Assistente: página da extensão (popup no Chrome; "abrir extensão" na célula da conta no IdleStack).
// Mostra um resumo do que está guardado e permite apagar. Só textContent.
'use strict';

const CHAVE = 'evo';

function mostrar() {
  chrome.storage.local.get(CHAVE, (r) => {
    const g = r?.[CHAVE] ?? {};
    const zonas = Object.keys(g.zonas ?? {}).length;
    const atributos = Object.keys(g.atributos ?? {}).length;
    const log = Array.isArray(g.log) ? g.log : [];
    document.getElementById('resumo').textContent = `${zonas} caçada(s) conhecida(s), ${atributos} atributo(s), ${log.length} registro(s).`;
    const ul = document.getElementById('registro');
    ul.replaceChildren(
      ...log
        .slice(-10)
        .reverse()
        .map((x) => {
          const li = document.createElement('li');
          li.textContent = `${new Date(x.quando).toLocaleTimeString('pt-BR', { hour12: false })} ${x.texto}`;
          return li;
        }),
    );
  });
}

document.getElementById('apagar').addEventListener('click', () => {
  chrome.storage.local.remove(CHAVE, () => {
    document.getElementById('feito').textContent = 'Dados apagados.';
    mostrar();
  });
});

mostrar();
