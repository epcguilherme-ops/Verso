/* Aplica a cara escolhida antes de desenhar a tela, para não piscar a cor errada. */
(function(){var t;try{t=JSON.parse(localStorage.getItem('verso.tema'))}catch(e){}
  if(t==='coral'||t==='escuro')document.documentElement.dataset.tema=t;
  var c={coral:'#f8f9ff',escuro:'#111319'}[t]||'#eceef2',m=document.querySelector('meta[name=theme-color]');if(m)m.content=c})();
