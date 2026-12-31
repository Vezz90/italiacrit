/* ICS - il disegno della scheda atleta approvata (ricavato da modello.html), montato dentro il sito in un riquadro isolato.
   io: { radice, ospite, registrato, api(percorso), vai(indirizzo), segue(id), azione(nome, atleta) } */
window.ICSAtletaVista = function (DATI, primo, io) {
// gli elementi si cercano prima nel riquadro della scheda
const document = {
  getElementById: i => io.radice.getElementById(i) || window.document.getElementById(i),
  querySelector: s => io.radice.querySelector(s), querySelectorAll: s => io.radice.querySelectorAll(s),
  createElement: t => window.document.createElement(t),
  get body() { return window.document.body; }, get hidden() { return window.document.hidden; }, get activeElement() { return io.radice.activeElement; },
  get title() { return window.document.title; }, set title(v) { window.document.title = v; }
};
const MESI=['gen','feb','mar','apr','mag','giu','lug','ago','set','ott','nov','dic'];
const esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const SIGLE=new Set(['GP','ASD','A.S.D.','MTB','U23','UC','GB','II','III']);
const bello=s=>String(s).toLowerCase().split(/(\s+|-)/).map(w=>SIGLE.has(w.toUpperCase())?w.toUpperCase():w.charAt(0).toUpperCase()+w.slice(1)).join('').replace(/\b(Di|Del|Della|Dei|Delle|E|Da|De|Al)\b/g,(m,_,i)=>i?m.toLowerCase():m);
const num=n=>n.toLocaleString('it-IT');
const data=d=>`${+d.slice(8)} ${MESI[+d.slice(5,7)-1]}`;
const ini=a=>(a.nome?a.nome[0]+a.cognome[0]:a.cognome.split(' ').map(w=>w[0]).slice(0,2).join('')).toUpperCase();
const breve=a=>a.nome?`${a.nome[0]}. ${bello(a.cognome)}`:bello(a.cognome);
const ICONE={coppa:'<path d="M8 4h8v5a4 4 0 0 1-8 0zM8 6H4v1a4 4 0 0 0 4 4M16 6h4v1a4 4 0 0 1-4 4M12 13v4M8 20h8M10 17h4"/>',podio:'<path d="M3 20v-6h6v6M9 20V8h6v12M15 20v-4h6v4M2 20h20"/>',bandiera:'<path d="M5 21V4M5 5c4-2 6 2 10 0l4-1v9c-4 2-6-2-10 0l-4 1"/>',barre:'<path d="M5 20v-5M12 20V10M19 20V4"/>',stella:'<path d="m12 4 2.4 5 5.6.8-4 3.9 1 5.5-5-2.6-5 2.6 1-5.5-4-3.9 5.6-.8z"/>',due:'<circle cx="9" cy="9" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M3 20c0-3.5 2.7-5.5 6-5.5s6 2 6 5.5M16 15c3 0 5 1.6 5 4.5"/>',cond:'<circle cx="6" cy="12" r="2.5"/><circle cx="17" cy="6" r="2.5"/><circle cx="17" cy="18" r="2.5"/><path d="m8.3 11 6.4-3.8M8.3 13l6.4 3.8"/>'};
const ic=n=>`<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONE[n]}</svg>`;
const conta=a=>({v:a.ris.filter(r=>r[2]===1).length,s:a.ris.filter(r=>r[2]===2).length,t:a.ris.filter(r=>r[2]===3).length,dieci:a.ris.filter(r=>r[2]>0&&r[2]<=10).length,g:a.ris.length});
const volto=(a,cls)=>`<div class="faccia ${cls}">${a.foto?`<img src="${esc(a.foto)}" alt="">`:ini(a)}</div>`;
const NOMI={strada:'Strada',ciclocross:'Ciclocross'},SOCIAL={instagram:'Instagram',facebook:'Facebook',strava:'Strava',website:'Sito'};
const TIPI={regionale:'Reg.le',nazionale:'Naz.le',internazionale:'Int.le'};
Object.assign(ICONE,{instagram:'<rect x="4" y="4" width="16" height="16" rx="5"/><circle cx="12" cy="12" r="3.5"/><path d="M16.5 7.5h.01"/>',facebook:'<path d="M14 8h3V4h-3a4 4 0 0 0-4 4v3H7v4h3v5h4v-5h3l1-4h-4V8z"/>',strava:'<path d="M4 14 10 3l6 11M12 14l4 7 4-7"/>',website:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/>'});
const posto=r=>r[2]?`<span class="p p${r[2]}">${r[2]}°</span>`:'<span class="p">—</span>';
const molt=r=>r[4]?`${TIPI[r[5]]||''} ×${r[4]}`.trim():'';
const ORDINALI=['PRIMA','SECONDA','TERZA','QUARTA','QUINTA','SESTA','SETTIMA','OTTAVA','NONA','DECIMA'];
const maiuscole=t=>t&&t===t.toUpperCase()?bello(t):t;
// riconosce tappe e classifica generale (nomi del sito e di ProCyclingStats)
function tappa(nome){
  const n=String(nome).replace(/\s+/g,' ').trim();
  const m=n.match(/^(.*?)\s+[—–]\s+((?:Stage|Tappa|Prologue)\b.*|Classifica Generale)$/i)||n.match(new RegExp('^(.*?)\\s+((?:(?:'+ORDINALI.join('|')+')|\\d+\\s*[ªA°]?)\\s+TAPPA(?:\\s+.*)?|CLASSIFICA GENERALE|PROLOGO)$','i'));
  if(!m)return null;
  const base=m[1],resto=m[2],classe=(base.match(/\(([^)]*)\)/)||[])[1]||'';
  const parole=base.replace(/\([^)]*\)/g,' ').toUpperCase().match(/[A-ZÀ-Ü]+/g)?.filter(w=>!['DI','DEL','DELLA','DELL','DEI','D','IL','LA','DE','REGIONE','JUNIORES','INTERNAZIONALE'].includes(w))||[];
  if(!parole.length)return null;
  const gen=/classifica generale/i.test(resto);let etichetta=gen?'Classifica generale':'',percorso='';
  if(!gen){let k;
    if(k=resto.match(/^(?:Stage|Tappa)\s+(\d+[a-z]?)(?:\s*\(ITT\))?\s*[-–—]?\s*(.*)$/i)){etichetta='Tappa '+k[1];percorso=k[2]}
    else if(k=resto.match(new RegExp('^('+ORDINALI.join('|')+'|\\d+)\\s*[ªA°]?\\s+TAPPA\\s*(.*)$','i'))){etichetta='Tappa '+(ORDINALI.indexOf(k[1].toUpperCase())+1||k[1]);percorso=maiuscole(k[2].toUpperCase())}
    else{etichetta='Prologo';percorso=resto.replace(/^(prologo|prologue)\s*[-–—]?\s*/i,'')}
  }
  return{base:maiuscole(base.replace(/\s*\([^)]*\).*$/,'').trim()),classe,parole,gen,etichetta,percorso};
}
// l'elenco diventa una fila di blocchi: gare singole e corse a tappe
function blocchi(l){
  const corse=[],out=[];
  for(const r of l){
    const t=tappa(r[1]);if(!t){out.push({r});continue}
    const g=+new Date(r[0]);
    let c=corse.find(c=>Math.abs(c.ultimo-g)<=10*864e5&&(t.parole.every(w=>c.parole.includes(w))||c.parole.every(w=>t.parole.includes(w))));
    if(!c){c={parole:t.parole,base:t.base,classe:t.classe,righe:[],ultimo:g};corse.push(c);out.push(c)}
    c.ultimo=g;c.classe=c.classe||t.classe;if(r[8]&&!String(r[8]).startsWith('EXT_')&&!String(r[8]).startsWith('PCS_'))c.base=t.base;
    c.righe.push({r,t});
  }
  return out.map(b=>b.righe&&b.righe.length<2?{r:b.righe[0].r}:b);
}
// quante gare mostrare senza spezzare una corsa a tappe
function primeGare(l,n){const out=[];let k=0;for(const b of blocchi(l)){if(k>=n)break;const righe=b.righe?b.righe.map(x=>x.r):[b.r];out.push(...righe);k+=righe.length}return out}
const celle=r=>`<td class="largo">${molt(r)||'—'}</td><td class="largo dx">${esc(r[6])||'—'}</td><td class="largo dx">${esc(r[7])||'—'}</td><td class="pts dx">${r[3]??'—'}</td><td class="info">${molt(r)?`<span>${molt(r)}</span>`:''}${r[6]?`<span>${esc(r[6])} km</span>`:''}${r[7]?`<span>media ${esc(r[7])}</span>`:''}</td>`;
const garaDi=r=>/^(EXT_|PCS_|ARC_)|\||^$/.test(String(r[8]||''))?'':`data-vai-a="/gara/${encodeURIComponent(r[8])}"`;
const rigaGara=r=>`<tr class="${r[3]===0?'fuori':''}" ${garaDi(r)}><td class="data">${data(r[0])}</td><td>${posto(r)}</td><td class="nome">${esc(r[1]===r[1].toUpperCase()?bello(r[1]):r[1])}</td>${celle(r)}</tr>`;
function righeCorsa(c,squadra){
  const giorni=c.righe.map(x=>x.r[0]).sort(),da=giorni[0],a=giorni.at(-1),quando=da===a?data(da):da.slice(0,7)===a.slice(0,7)?`${+da.slice(8)}–${data(a)}`:`${data(da)} – ${data(a)}`;
  const punti=c.righe.reduce((s,x)=>s+(x.r[3]||0),0),italia=c.righe.some(x=>!/^(EXT_|PCS_)/.test(String(x.r[8])));
  const numero=x=>parseFloat(x.t.etichetta.replace(/\D+/g,''))||0;
  // come su PCS: prima le classifiche finali, poi le tappe dall'ultima alla prima
  const ordine=c.righe.slice().sort((x,y)=>(y.t.gen-x.t.gen)||y.r[0].localeCompare(x.r[0])||numero(y)-numero(x));
  return `<tr class="corsa"><td colspan="8"><div><span class="quando">${quando}</span><span class="chi_">${italia?'<i class="it" role="img" aria-label="Italia"></i>':''}<b>${esc(c.base)}</b>${c.classe?` <em>(${esc(c.classe)})</em>`:''}<small>${esc(bello(squadra||''))}</small></span>${punti?`<strong>+${punti} pt</strong>`:''}</div></td></tr>`+
    ordine.map(({r,t})=>`<tr class="tappa${t.gen?' gen':''}${r[3]===0?' fuori':''}" ${garaDi(r)}><td class="data">${t.gen?'':data(r[0])}</td><td>${posto(r)}</td><td class="nome">${t.gen?'<i class="maglia" aria-hidden="true"></i>':''}<b>${t.etichetta}</b>${t.percorso?' · '+esc(t.percorso):''}</td>${celle(r)}</tr>`).join('');
}
// raggruppa=false: una riga per gara nell'ordine dato (le tappe non si raccolgono sotto la loro corsa)
const tabella=(l,squadra,raggruppa=true)=>`<table class="tutti"><thead><tr><th>Data</th><th>Pos</th><th>Gara</th><th>Molt.</th><th class="dx">Km</th><th class="dx">Media</th><th class="dx">Punti</th></tr></thead><tbody>${raggruppa?blocchi(l).map(b=>b.righe?righeCorsa(b,squadra):rigaGara(b.r)).join(''):l.map(rigaGara).join('')}</tbody></table>`;
const memoria=(()=>{const m={};return{leggi:k=>{try{return localStorage.getItem(k)}catch(e){return m[k]||null}},scrivi:(k,v)=>{m[k]=v;try{v?localStorage.setItem(k,v):localStorage.removeItem(k)}catch(e){}}}})();
let id=primo, disciplina='strada', anno=null, stagione=null, scheda='Panoramica', scelta=0, registrato=io.registrato;
// un solo anno per tutta la pagina: su strada e' l'anno solare, nel ciclocross la stagione che comincia in quell'anno
const chiaveDi=(k,y)=>k==='strada'?y:`${y}/${String(+y+1).slice(2)}`;
const anniDi=p=>{const l=[...new Set(Object.values(p.discipline).flatMap(st=>Object.keys(st).map(x=>x.slice(0,4))))].sort().reverse();return l.length?l:[String(new Date().getFullYear())]};
function attuale(){
  const p=DATI[id],anni=anniDi(p);
  if(anno===null){anno=anni[0];const k=['strada','ciclocross'].filter(k=>Object.keys(p.discipline[k]||{}).some(x=>x.startsWith(anno)));if(!k.includes(disciplina))disciplina=k[0]||'strada'}
  else if(!anni.includes(anno))anno=anni[0];
  stagione=chiaveDi(disciplina,anno);
  const trovata=p.discipline[disciplina]?.[stagione],vuoto=!trovata;
  const d=trovata||{ris:[],extra:[],galleria:[],video:[],rivali:[],vicini:[],andamento:[],pos:0,punti:0,team:'',storico:anno<anniDi(p)[0]};
  return{p,d,anni,vuoto,a:{...p,...d,categoria:vuoto?'':d.categoria||p.categoria},b:d.rivale,chiave:`ics-prova-foto:${id}:${disciplina}:${stagione}`};
}
const miniature=(g,n,pin)=>`<div class="foto">${g.slice(0,n).map((f,i)=>`<button data-apri="${i}" class="${f.src===pin?'pin':''}" title="Apri la foto"><img src="${esc(f.src)}" alt="${esc(bello(f.gara))}" loading="lazy"><small>${data(f.data)} · ${esc(bello(f.gara))}</small></button>`).join('')}</div>`;
const eta=iso=>{const o=new Date(),n=new Date(iso+'T00:00:00');return o.getFullYear()-n.getFullYear()-(o<new Date(o.getFullYear(),n.getMonth(),n.getDate())?1:0)};
const nascita=iso=>`${+iso.slice(8)} ${['gennaio','febbraio','marzo','aprile','maggio','giugno','luglio','agosto','settembre','ottobre','novembre','dicembre'][+iso.slice(5,7)-1]} ${iso.slice(0,4)}`;

// posizione in classifica: dopo ogni gara (stagione in corso e ciclocross) oppure anno per anno
function storiaDi(p){return Object.keys(p.discipline[disciplina]).sort().reverse().map(y=>{const s=p.discipline[disciplina][y];return[y,s.categoria||p.categoria,s.pos,s.punti]})}
const gareDi=s=>[...s.ris,...s.extra].sort((x,y)=>y[0].localeCompare(x[0]));
const riepilogativa=r=>/classifica generale|general classification|classifica finale/i.test(r[1]);
const kmDi=r=>{if(riepilogativa(r))return 0;const v=parseFloat(String(r[6]).replace(',','.'));return v>0&&v<400?v:0};
const mediaDi=r=>{if(riepilogativa(r))return 0;const v=parseFloat(String(r[7]).replace(',','.'));return v>15&&v<60?v:0};
const quanti=l=>({g:l.length,v:l.filter(r=>r[2]===1).length,p:l.filter(r=>r[2]>0&&r[2]<=3).length,d:l.filter(r=>r[2]>0&&r[2]<=10).length,pt:l.reduce((s,r)=>s+(r[3]||0),0)});
const bello2=n=>n===n.toUpperCase()?bello(n):n;
const dec=(v,n=1)=>v.toLocaleString('it-IT',{minimumFractionDigits:n,maximumFractionDigits:n});
const scheda_=(titolo,corpo,classe='',nota='')=>`<section class="card ${classe}"><div class="testa"><h2>${titolo}</h2>${nota?`<span class="nota">${nota}</span>`:''}</div>${corpo}</section>`;
const colonne=l=>{const M=Math.max(...l.map(x=>x[1]),1);return `<div class="colonne">${l.map(([et,v,tip])=>`<div title="${esc(tip||et+': '+v)}"><em>${v||''}</em><i><u style="height:${v/M*100}%"></u></i><span>${et}</span></div>`).join('')}</div>`};
function ciambella(l){
  const c=quanti(l),parti=[['Vittorie',c.v,'#e0a800'],['2° e 3°',c.p-c.v,'#9aa4b2'],['4°–10°',c.d-c.p,'var(--acc)'],['Oltre il 10°',c.g-c.d,'#d5dbe5']],R=52,C=2*Math.PI*R;let off=0;
  return `<div class="torta"><svg viewBox="0 0 140 140" role="img" aria-label="Ripartizione dei piazzamenti">${parti.map(([n,v,col])=>{if(!v)return '';const len=v/Math.max(c.g,1)*C,s=`<circle cx="70" cy="70" r="${R}" fill="none" stroke="${col}" stroke-width="20" stroke-dasharray="${len} ${C-len}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"><title>${n}: ${v}</title></circle>`;off+=len;return s}).join('')}<text x="70" y="70" text-anchor="middle" class="tot">${c.g}</text><text x="70" y="88" text-anchor="middle">gare</text></svg>
    <ul>${parti.map(([n,v,col])=>`<li><i style="background:${col}"></i><span>${n}</span><b>${v}</b><small>${c.g?Math.round(v/c.g*100):0}%</small></li>`).join('')}</ul></div>`;
}
function paginaStatistiche(p,d){
  const l=gareDi(d),c=quanti(l),cx=disciplina==='ciclocross',vecchia=!!d.storico;
  const conKm=l.filter(kmDi),km=conKm.reduce((s,r)=>s+kmDi(r),0),vel=l.filter(mediaDi),media=vel.length?vel.reduce((s,r)=>s+mediaDi(r),0)/vel.length:0,veloce=vel.slice().sort((x,y)=>mediaDi(y)-mediaDi(x))[0],lunga=conKm.slice().sort((x,y)=>kmDi(y)-kmDi(x))[0];
  const percento=(n,t)=>t?Math.round(n/t*100)+'%':'—';
  const resa=`<div class="numeri tre"><div><span class="num">${percento(c.v,c.g)}</span>Vittorie</div><div><span class="num">${percento(c.p,c.g)}</span>Sul podio</div><div><span class="num">${percento(c.d,c.g)}</span>Nei primi 10</div></div>${vecchia?'':`<p class="nota" style="margin-top:14px">Media di <b>${c.g?dec(c.pt/Math.max(d.ris.length,1)):0}</b> punti per gara a punti.</p>`}`;
  const tipi=['internazionale','nazionale','regionale'].map(t=>[{internazionale:'Internazionali',nazionale:'Nazionali',regionale:'Regionali'}[t],quanti(l.filter(r=>r[5]===t))]).filter(x=>x[1].g);
  const altre=l.filter(r=>!r[5]).length;
  const perTipo=tipi.length?`<table><tr><th>Gare</th><th class="dx">Corse</th><th class="dx">Vinte</th><th class="dx">Podi</th>${vecchia?'':'<th class="dx">Punti</th>'}</tr>${tipi.map(([n,x])=>`<tr><td><b>${n}</b></td><td class="dx">${x.g}</td><td class="dx">${x.v}</td><td class="dx">${x.p}</td>${vecchia?'':`<td class="dx">${num(x.pt)}</td>`}</tr>`).join('')}</table>${altre?`<p class="nota" style="margin-top:8px">Per ${altre} gare il livello non è indicato.</p>`:''}`:'<p class="vuoto">Il livello delle gare non è disponibile per questa stagione.</p>';
  const strada=conKm.length||vel.length?`<dl class="righe"><dt>Chilometri di gara</dt><dd>${km?num(Math.round(km))+' km':'—'}</dd><dt>Media delle gare</dt><dd>${media?dec(media)+' km/h':'—'}</dd>${lunga?`<dt>La più lunga</dt><dd>${dec(kmDi(lunga))} km<small>${esc(bello2(lunga[1]))}</small></dd>`:''}${veloce?`<dt>La più veloce</dt><dd>${dec(mediaDi(veloce))} km/h<small>${esc(bello2(veloce[1]))}</small></dd>`:''}</dl><p class="nota" style="margin-top:8px">Distanza nota per ${conKm.length} gare su ${c.g}${vel.length?`, media per ${vel.length}`:''}.</p>`:'<p class="vuoto">Distanze e medie non disponibili.</p>';
  const ordine=cx?[8,9,10,11,0,1]:[0,1,2,3,4,5,6,7,8,9,10,11],usati=ordine.filter(m=>l.some(r=>+r[0].slice(5,7)-1===m));
  const mesi=usati.length?ordine.slice(ordine.indexOf(usati[0]),ordine.indexOf(usati.at(-1))+1):[];
  const mese=m=>quanti(l.filter(r=>+r[0].slice(5,7)-1===m));
  const quale=memoria.leggi('ics-prova-mese')||'v',opz=[['v','Vittorie'],['p','Podi'],['d','Nei primi 10'],['g','Gare'],...(vecchia?[]:[['pt','Punti']])],q=opz.some(o=>o[0]===quale)?quale:'v';
  const perMese=`<div class="scelte">${opz.map(([k,n])=>`<button data-mese="${k}" aria-pressed="${k===q}">${n}</button>`).join('')}</div>${colonne(mesi.map(m=>[MESI[m],mese(m)[q]]))}`;
  const reg={};for(const r of l){const n=r[9]&&!['UNDER','ESTERO'].includes(r[9])?r[9]:'';if(n){const x=reg[n]??={g:0,v:0};x.g++;if(r[2]===1)x.v++}}
  const regioni=Object.entries(reg).sort((x,y)=>y[1].g-x[1].g).slice(0,7),M=Math.max(...regioni.map(x=>x[1].g),1);
  return scheda_('Piazzamenti',ciambella(l),'',stagione)+scheda_('Rendimento',resa)+scheda_('Per livello di gara',perTipo)+
    scheda_('Mese per mese',perMese,regioni.length?'larga':'tutta')+(regioni.length?scheda_('Dove ha corso',`<div class="dist regioni">${regioni.map(([n,x])=>`<span title="${esc(bello(n))}">${esc(bello(n))}</span><i><u style="width:${x.g/M*100}%"></u></i><b>${x.g}</b>`).join('')}</div>`,'','gare per regione'):'')+
    (cx?'':scheda_('Chilometri e velocità',strada,'tutta'));
}
const recordDisponibili=stagioni=>disciplina==='strada'&&stagioni.length>0&&stagioni.every(s=>s.record);
function notaRecord(){return '<p class="nota">Vittorie e podi usano gli stessi risultati dei Record di sempre. I risultati del profilo includono anche piazzamenti fuori da quel conteggio.</p>'}
// schede di altri siti incollate dall'amministratore: tutte le stagioni della specialita, anche le gare all'estero
const TIPI_TITOLO={CN:'Campionato italiano',CM:'Mondiale',CE:'Europeo',EK:'Europeo'};
function archivioCx(p){
  return (p.archivio||[]).filter(x=>x.disciplina===disciplina&&x.stagioni.length).map(x=>archivioUno(x)).join('');
}
function archivioUno(x){
  const pos=g=>typeof g.pos==='number'?`<span class="p p${g.pos}">${g.pos}°</span>`:`<span class="p">${esc(g.pos||'—')}</span>`;
  const anno=s=>`${s.slice(0,4)}/${s.slice(7,9)}`;
  const tot=x.stagioni.flatMap(s=>s.gare),vinte=tot.filter(g=>g.pos===1).length,podi=tot.filter(g=>typeof g.pos==='number'&&g.pos<=3).length;
  const testa=`<dl class="righe">${[['Gare',tot.length],['Vittorie',vinte],['Podi',podi],['Stagioni',x.stagioni.length],...(x.uci?[['Ranking UCI',`${x.uci.pos}°${x.uci.stagione?' ('+anno(x.uci.stagione)+')':''}`]]:[])].map(([n,v])=>`<dt>${n}</dt><dd class="grande">${typeof v==='number'?num(v):esc(v)}</dd>`).join('')}</dl>`;
  const medaglie=x.medaglie?.length?`<p style="margin-top:10px">${x.medaglie.map(m=>`<b>${m.pos}°</b> ${esc(TIPI_TITOLO[m.tipo]||m.tipo)} ${esc(m.cat)} ${m.anno} <small>(${esc(m.luogo)})</small>`).join(' · ')}</p>`:'';
  const stagioni=x.stagioni.map((s,i)=>{const v=s.gare.filter(g=>g.pos===1).length;
    return `<details ${i<2?'open':''}><summary><b>${anno(s.stagione)}</b><span>${s.categoria?esc(s.categoria)+' · ':''}${s.gare.length} ${s.gare.length===1?'gara':'gare'}${v?` · ${v} ${v===1?'vittoria':'vittorie'}`:''}</span></summary>
      <div class="largo-scorri"><table class="tutti"><thead><tr><th>Data</th><th>Pos</th><th>Gara</th><th>Cat.</th><th>Classe</th></tr></thead><tbody>${s.gare.map(g=>`<tr><td class="data">${data(g.data)} ${g.data.slice(0,4)}</td><td>${pos(g)}</td><td class="nome">${esc(g.gara)}${g.paese&&g.paese!=='Italia'?` <small>${esc(g.paese)}</small>`:''}</td><td>${esc(g.cat)}</td><td>${esc(g.classe)}</td></tr>`).join('')}</tbody></table></div></details>`}).join('');
  const classifiche=x.classifiche?.length?`<p class="nota" style="margin-top:10px">Classifiche: ${x.classifiche.map(c=>`${esc(c.nome)} ${anno(c.stagione)} ${esc(c.cat)}: <b>${esc(String(c.pos??'—'))}${typeof c.pos==='number'?'°':''}</b>`).join(' · ')}</p>`:'';
  return scheda_(`Tutte le stagioni ${disciplina==='strada'?'su strada':'nel ciclocross'}`,testa+medaglie+stagioni+classifiche,'tutta',`${anno(x.stagioni.at(-1).stagione)}–${anno(x.stagioni[0].stagione)}`);
}
function paginaCarriera(p){
  if(!p.discipline[disciplina])return archivioCx(p);
  return paginaCarriera_(p)+archivioCx(p);
}
function paginaCarriera_(p){
  const anni=Object.keys(p.discipline[disciplina]).sort(),st=anni.map(y=>{const s=p.discipline[disciplina][y];return{y,s,c:quanti(gareDi(s))}});
  const tot=quanti(st.flatMap(x=>gareDi(x.s))), tutteVittorie=tot.v;
  const record=recordDisponibili(st.map(x=>x.s));
  if(record){
    for(const x of st){x.c.v=x.s.record.w;x.c.p=x.s.record.pd}
    tot.v=st.reduce((n,x)=>n+x.c.v,0);tot.p=st.reduce((n,x)=>n+x.c.p,0);
  }
  const quale=memoria.leggi('ics-prova-anno')||'v',opz=[['v','Vittorie'],['p','Podi'],['d','Nei primi 10'],['g','Gare']];
  const riepilogo=`<dl class="righe">${[['Vittorie',tot.v],...(record&&tutteVittorie!==tot.v?[['Vittorie nei risultati del profilo',tutteVittorie]]:[]),['Podi',tot.p],['Nei primi 10',tot.d],['Gare',tot.g],['Stagioni',anni.length]].map(([n,v])=>`<dt>${n}</dt><dd class="grande">${num(v)}</dd>`).join('')}</dl>${record?notaRecord():''}`;
  const perAnno=`<div class="scelte">${opz.map(([k,n])=>`<button data-anno="${k}" aria-pressed="${k===quale}">${n}</button>`).join('')}</div>${colonne(st.map(x=>[x.y,x.c[quale]]))}`;
  const squadre=`<ul class="squadre">${st.slice().reverse().map(({y,s,c})=>`<li><b>${y}</b>${s.fotoTeam?`<img src="${esc(s.fotoTeam)}" alt="">`:`<span class="logo">${esc((s.team||'?').replace(/[^A-Za-zÀ-ÿ ]/g,'').trim().split(/\s+/).slice(0,2).map(w=>w[0]||'').join('').toUpperCase())}</span>`}<div><strong>${esc(bello(s.team))||'—'}</strong><small>${c.g} ${c.g===1?'gara':'gare'}${s.categoria?' · '+s.categoria:''}</small></div></li>`).join('')}</ul>`;
  const tabella_=`<div class="largo-scorri"><table class="carriera"><thead><tr><th>Anno</th><th class="cat">Categoria</th><th class="dx">Gare</th><th class="dx">Vinte</th><th class="dx">Podi</th><th class="dx">Nei 10</th><th class="dx">Class.</th><th class="dx">Punti</th></tr></thead><tbody>${st.slice().reverse().map(({y,s,c})=>`<tr class="${y===stagione?'io':''}"><td><button class="link" data-vai="${y}">${y}</button></td><td class="cat">${s.categoria||p.categoria}</td><td class="dx">${c.g}</td><td class="dx">${c.v}</td><td class="dx">${c.p}</td><td class="dx">${c.d}</td><td class="dx"><b>${s.pos?s.pos+'°':'—'}</b></td><td class="dx">${s.punti==null?'—':num(s.punti)}</td></tr>`).join('')}</tbody><tfoot><tr><td><b>Totale</b></td><td class="cat"></td><td class="dx"><b>${tot.g}</b></td><td class="dx"><b>${tot.v}</b></td><td class="dx"><b>${tot.p}</b></td><td class="dx"><b>${tot.d}</b></td><td></td><td></td></tr></tfoot></table></div>`;
  const classifica=storiaDi(p).some(x=>x[2])?`<section class="card conchart larga"><div class="testa"><h2>Posizione in classifica</h2><span class="nota">finale, anno per anno</span></div><div class="tela" id="classchart" data-tipo="anni"></div></section>`:'';
  return scheda_('In carriera',riepilogo,'',anni[0]===anni.at(-1)?anni[0]:`${anni[0]}–${anni.at(-1)}`)+scheda_('Anno per anno',perAnno,'larga')+classifica+scheda_('Squadre',squadre,classifica?'':'tutta')+
    scheda_('Stagione per stagione',tabella_+'<p class="nota" style="margin-top:8px">Fino al 2025 i punti sono quelli dell\'archivio, calcolati con un sistema diverso da quello attuale.</p>','tutta');
}
function paginaAlbo(p){
  const tutte=Object.keys(p.discipline[disciplina]).sort().reverse().map(y=>[y,gareDi(p.discipline[disciplina][y]).filter(r=>r[2]===1)]).filter(x=>x[1].length),n=tutte.reduce((s,x)=>s+x[1].length,0);
  const stagioni=Object.values(p.discipline[disciplina]),record=recordDisponibili(stagioni);
  const totale=record?stagioni.reduce((s,x)=>s+x.record.w,0):n;
  const miei=p.titoli.filter(t=>(disciplina==='ciclocross')===(t.prova==='CICLOCROSS'));
  const conta_=(tipo,medaglie)=>miei.filter(t=>t.tipo===tipo&&(medaglie||t.pos===1||!t.medaglia)).length;
  const bacheca=`<div class="bacheca">${[['wc','Mondiali',conta_('wc',true),'medaglie'],['eu','Europei',conta_('eu',true),'medaglie'],['it','Italiani',conta_('it'),'titoli'],['reg','Regionali',conta_('reg'),'titoli'],['vin','Vittorie',totale,record?'nei record ICS':'in carriera']].map(([k,nome,v,sotto])=>`<div class="${v?'':'zero'}"><span class="titolo t-${k}"><i></i></span><span class="num">${v}</span><b>${nome}</b><small>${sotto}</small></div>`).join('')}</div>`;
  const vittorie=tutte.length?tutte.map(([y,l],i)=>`<details ${i<2?'open':''}><summary><b>${y}</b><span>${l.length} ${l.length===1?'vittoria':'vittorie'}</span></summary><ol class="vinte">${l.map(r=>`<li><time>${data(r[0])}</time><span>${esc(bello2(r[1]))}</span><small>${[molt(r),kmDi(r)?dec(kmDi(r))+' km':'',mediaDi(r)?dec(mediaDi(r))+' km/h':''].filter(Boolean).join(' · ')}</small></li>`).join('')}</ol></details>`).join(''):`<p class="vuoto">Nessuna vittoria registrata nel ${NOMI[disciplina].toLowerCase()}.</p>`;
  return scheda_('Bacheca',bacheca,'tutta')+albo(p)+scheda_(record&&totale!==n?'Vittorie nei risultati del profilo':'Tutte le vittorie',(record&&totale!==n?notaRecord():'')+vittorie,'tutta',n?String(n):'');
}
function schedaAndamento(p,d,a){
  if(d.inArrivo)return `<section class="card"><div class="testa"><h2>Andamento in classifica</h2></div><p class="vuoto">Sto ricostruendo la classifica del ${stagione}: comparirà qui da sola tra poco.</p></section>`;
  const gare=(d.andamento||[]).length>=2;
  if(!gare)return `<section class="card"><div class="testa"><h2>Andamento in classifica</h2></div><p class="vuoto">${d.pos?'Dati insufficienti per questa stagione.':'Non risulta in classifica in questa stagione.'}</p></section>`;
  let sotto='';
  if(gare){const r=d.andamento.map(x=>x[1]);sotto=`<div class="sintesi"><span>${d.storico||d.finale?'finale':'oggi'} <b>${r.at(-1)}°</b></span><span>migliore <b>${Math.min(...r)}°</b></span><span>peggiore <b>${Math.max(...r)}°</b></span></div><div class="dettaglio nota">Tocca un punto per vedere la gara</div>`}
  return `<section class="card conchart"><div class="testa"><h2>Andamento in classifica</h2><span class="nota">${d.storico&&disciplina==='strada'?'ricostruito':'dopo ogni gara'}</span></div><div class="tela" id="classchart" data-tipo="gare"></div>${sotto}</section>`;
}
function graficoClassifica(){
  const box=document.getElementById('classchart');if(!box)return;
  const {p,d,a}=attuale(),W=Math.max(240,box.clientWidth),H=Math.max(200,box.clientHeight),sx=36,dx=14,su=18,giu=34,anni=box.dataset.tipo==='anni';
  let pt;
  if(anni)pt=storiaDi(p).filter(x=>x[2]).reverse().map(x=>({y:x[2],x:x[0],et:x[0],sub:x[1].replace('Esordienti','Esord.').replace('Elite-U23','U23'),info:`${x[0]} · ${x[1]}: ${x[2]}° con ${num(x[3])} punti`,oro:x[0]===stagione}));
  else pt=d.andamento.map(r=>({y:r[1],t:Date.parse(r[0]),pos:r[2],info:r[2]?`${data(r[0])} · ${r[2]}° ${bello(r[4])} → ${r[1]}° in classifica`:`${r[4]}: ${r[1]}°`}));
  const max=Math.max(...pt.map(q=>q.y),5),t0=anni?0:pt[0].t,t1=anni?0:Math.max(pt.at(-1).t,t0+864e5);
  const X=(q,i)=>sx+8+(W-sx-dx-16)*(anni?(pt.length>1?i/(pt.length-1):.5):(q.t-t0)/(t1-t0)),Y=v=>su+(H-su-giu)*(v-1)/(max-1);
  let h=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Posizione in classifica">`;
  for(const v of [...new Set([1,Math.round(max/3),Math.round(max*2/3),max])].filter(v=>v>=1))h+=`<path d="M${sx} ${Y(v)}H${W-dx}" stroke="var(--line)"/><text x="${sx-6}" y="${Y(v)+4}" text-anchor="end">${v}°</text>`;
  if(!anni){const m=new Date(t0);m.setDate(1);m.setMonth(m.getMonth()+1);for(;m.getTime()<=t1;m.setMonth(m.getMonth()+1))h+=`<text x="${X({t:m.getTime()})}" y="${H-12}" text-anchor="middle">${MESI[m.getMonth()]}</text>`}
  const linea=pt.map((q,i)=>`${i?'L':'M'}${X(q,i).toFixed(1)} ${Y(q.y).toFixed(1)}`).join('');
  h+=`<path d="${linea}L${X(pt.at(-1),pt.length-1)} ${Y(max)}L${X(pt[0],0)} ${Y(max)}Z" fill="var(--acc)" opacity=".1"/><path d="${linea}" fill="none" stroke="var(--acc)" stroke-width="2.5" stroke-linejoin="round"/>`;
  pt.forEach((q,i)=>{const c=anni?'var(--acc)':q.pos===1?'#e0a800':q.pos&&q.pos<=3?'#9aa4b2':'var(--acc)';
    h+=`<circle cx="${X(q,i)}" cy="${Y(q.y)}" r="${q.oro?7:anni?5:4.5}" fill="${q.oro||(!anni&&q.pos&&q.pos<=3)?c:'#fff'}" stroke="${c}" stroke-width="2" data-info="${esc(q.info)}"><title>${esc(q.info)}</title></circle>`;
    if(anni)h+=`<text class="v" x="${X(q,i)}" y="${Y(q.y)<su+12?Y(q.y)+22:Y(q.y)-11}" text-anchor="middle">${q.y}°</text><text x="${X(q,i)}" y="${H-18}" text-anchor="middle">${q.et}</text><text x="${X(q,i)}" y="${H-4}" text-anchor="middle" style="font-size:10px">${q.sub}</text>`});
  box.innerHTML=h+'</svg>';
}
function schedaRivali(d,classe){
  if(!d.rivali?.length)return '';
  const quanti=classe==='tutta'?6:4;
  return `<section class="card ${classe}"><div class="testa"><h2>Rivali frequenti</h2><span class="nota">più spesso nei primi 10 delle stesse gare</span></div><div class="rivali">${d.rivali.slice(0,quanti).map(r=>{const n={nome:'',cognome:r.nome};return `<div class="riv" data-vai-a="/atleta/${encodeURIComponent(r.atleta_id)}">${volto({...n,foto:r.foto},'r')}<div style="min-width:0"><b class="n" style="display:block">${esc(bello(r.nome))}</b><span class="sq">${esc(bello(r.team))}</span></div>
    <div class="h2h" role="img" aria-label="Davanti ${r.davanti} volte, dietro ${r.dietro}">${r.davanti?`<i class="s" style="flex:${r.davanti}">${r.davanti}</i>`:''}${r.dietro?`<i class="d" style="flex:${r.dietro}">${r.dietro}</i>`:''}</div>
    <small>${r.n} gare insieme · ultima ${data(r.ultima[0])}: ${r.ultima[1]}° contro ${r.ultima[2]}°</small></div>`}).join('')}</div><p class="nota" style="margin-top:10px">In rosso le volte in cui è arrivato davanti il corridore della scheda, in grigio quelle in cui è arrivato davanti il rivale.</p></section>`;
}
// scheda Media: in alto si sceglie cosa vedere (tutto, solo video, solo foto)
function paginaMedia(p,d,g,pin,nomeGalleria,vuotaFoto){
  const cosa=memoria.leggi('ics-prova-media')==='video'?'video':'foto',video=videoDi(p,d).l.length;
  const scelta_=`<div class="media-scelta tutta" role="group" aria-label="Cosa vedere">${[['foto','Foto',g.length],['video','Video',video]].map(([k,n,q])=>`<button data-media="${k}" aria-pressed="${k===cosa}">${n} <span>${q}</span></button>`).join('')}</div>`;
  const foto=`<section class="card tutta"><div class="testa"><h2>${nomeGalleria}</h2><span class="nota">Tocca una foto per aprirla</span></div>${g.length?miniature(g,g.length,pin):vuotaFoto}</section>`;
  return scelta_+(cosa==='foto'?foto:schedaVideo(p,d,'tutti'));
}
// video delle gare dell'anno scelto (mai quelli di altri anni)
const videoDi=(p,d)=>({l:d.video||[]});
function schedaVideo(p,d,quanti){
  const {l}=videoDi(p,d);
  const titolo=`Video ${stagione}`;
  if(!l.length)return quanti==='tutti'?`<section class="card tutta"><div class="testa"><h2>Video</h2></div><p class="vuoto">Nessun video delle sue gare nel ${stagione}.</p></section>`:'';
  const mostrati=quanti==='tutti'?l:l.slice(0,4);
  return `<section class="card tutta"><div class="testa"><h2>${titolo}</h2>${quanti==='tutti'?`<span class="nota">${l.length} video delle sue gare</span>`:`<button class="link" data-s="Media">Tutti i ${l.length} video →</button>`}</div><div class="video">${mostrati.map(v=>`<button data-video="${esc(v.url)}" data-titolo="${esc(v.titolo)}"><span class="schermo">${v.img?`<img src="${esc(v.img)}" alt="" loading="lazy">`:''}<i aria-hidden="true"></i></span><b>${esc(v.titolo)}</b><small>${data(v.data)} ${v.data.slice(0,4)} · ${v.pos}°${v.canale?' · '+esc(v.canale):''}</small></button>`).join('')}</div></section>`;
}
// ---------- finestre sopra la pagina: visore delle foto e lettore dei video, come sul sito
let chiudiSopra=null;
function sopra(contenuto,etichetta){
  chiudiSopra?.();
  const da=document.activeElement,v=document.createElement('div');
  v.className='sopra';v.setAttribute('role','dialog');v.setAttribute('aria-modal','true');v.setAttribute('aria-label',etichetta);
  v.innerHTML='<button class="chiudi" aria-label="Chiudi">✕</button>'+contenuto;
  io.radice.append(v);document.body.style.overflow='hidden';
  const tasti=e=>{if(e.key==='Escape')chiudiSopra();v.tasti?.(e)};
  chiudiSopra=()=>{v.remove();document.body.style.overflow='';removeEventListener('keydown',tasti);chiudiSopra=null;ultimo=Date.now();da?.focus?.({preventScroll:true})};
  addEventListener('keydown',tasti);
  v.addEventListener('click',e=>{e.stopPropagation();if(e.target===v||e.target.closest('.chiudi'))chiudiSopra()});
  v.querySelector('.chiudi').focus();
  return v;
}
function apriFoto(i){
  const {d,chiave}=attuale(),g=d.galleria;if(!g[i])return;
  const v=sopra(`<div class="visore"><button class="freccia" data-passo="-1" aria-label="Foto precedente">‹</button><img alt=""><button class="freccia" data-passo="1" aria-label="Foto successiva">›</button></div><p class="didascalia"></p><div class="sotto"><span class="conta"></span>${registrato?'<button class="fissa"></button>':''}</div>`,'Foto');
  const mostraFoto=()=>{const f=g[i],img=v.querySelector('img');img.src=f.src;img.alt=bello(f.gara);
    v.querySelector('.didascalia').textContent=`${bello(f.gara)} · ${data(f.data)} ${f.data.slice(0,4)} · foto: ${f.fonte}`;
    v.querySelector('.conta').textContent=`${i+1} / ${g.length}`;
    const b=v.querySelector('.fissa');if(b){const si=memoria.leggi(chiave)===f.src;b.textContent=si?'Foto in testata · torna alla rotazione':'Fissa questa foto in testata';b.classList.toggle('si',si)}
    v.querySelectorAll('.freccia').forEach(x=>x.hidden=g.length<2)};
  const passo=n=>{i=(i+n+g.length)%g.length;mostraFoto()};
  v.tasti=e=>{if(e.key==='ArrowLeft')passo(-1);if(e.key==='ArrowRight')passo(1)};
  v.addEventListener('click',e=>{const p=e.target.closest('[data-passo]');if(p)passo(+p.dataset.passo);
    if(e.target.closest('.fissa')){memoria.scrivi(chiave,memoria.leggi(chiave)===g[i].src?null:g[i].src);scelta=i;disegna();mostraFoto()}});
  let x0=null;v.addEventListener('touchstart',e=>x0=e.touches[0].clientX,{passive:true});
  v.addEventListener('touchend',e=>{if(x0===null)return;const dx=e.changedTouches[0].clientX-x0;x0=null;if(Math.abs(dx)>50)passo(dx<0?1:-1)});
  mostraFoto();
}
function apriVideo(url,titolo){
  const yt=url.match(/(?:v=|youtu\.be\/|\/shorts\/|\/live\/|\/embed\/)([A-Za-z0-9_-]{11})/);
  const lettore=yt?`<iframe src="https://www.youtube.com/embed/${yt[1]}?autoplay=1&rel=0" title="${esc(titolo)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen referrerpolicy="strict-origin-when-cross-origin"></iframe>`
    :/facebook\.com|fb\.watch/.test(url)?`<iframe src="https://www.facebook.com/plugins/video.php?href=${encodeURIComponent(url)}&show_text=false&autoplay=true" title="${esc(titolo)}" allow="autoplay; encrypted-media; picture-in-picture; fullscreen" allowfullscreen></iframe>`
    :`<video src="${esc(url)}" controls autoplay playsinline></video>`;
  sopra(`<div class="lettore">${lettore}</div><p class="didascalia">${esc(titolo)}</p>`,'Video');
}
// "Il momento": solo fatti calcolati dai risultati, come sul sito
function ilMomento(d,tutte){
  const corrente=!d.storico,l=(corrente?d.ris:tutte.filter(r=>r[2]>0)).slice().sort((x,y)=>y[0].localeCompare(x[0]));if(!l.length)return '';
  const ultima=l[0],vinta=l.find(r=>r[2]===1),celle=[],breveData=g=>`${data(g)} ${g.slice(0,4)}`;
  if(corrente&&disciplina==='strada'){
    const oggi=new Date();oggi.setHours(0,0,0,0);const giorni=Math.max(0,Math.round((oggi-new Date(ultima[0]+'T00:00:00'))/864e5));
    const da=new Date(oggi-28*864e5).toISOString().slice(0,10),recenti=l.filter(r=>r[0]>=da),pt=recenti.reduce((s,r)=>s+(r[3]||0),0);
    celle.push([giorni===0?'Oggi':`${giorni} ${giorni===1?'giorno':'giorni'}`,`dall'ultima gara in Italia (${data(ultima[0])})`],[`${pt} pt`,`nelle ultime 4 settimane, in ${recenti.length} ${recenti.length===1?'gara':'gare'}`]);
  }else celle.push([data(ultima[0]),'ultima gara della stagione']);
  const aPunti=l.filter(r=>r[3]>0).length;
  celle.push(corrente?[aPunti,`${aPunti===1?'gara':'gare'} a punti su ${l.length}`]:[l.length,l.length===1?'risultato':'risultati']);
  celle.push(vinta?[data(vinta[0]),`ultima vittoria · ${esc(bello2(vinta[1]))}`]:['—','nessuna vittoria in stagione']);
  const [v,p]=d.serie||[0,0],fila=v>=2?`${v} vittorie consecutive senza gare di categoria saltate in mezzo.`:p>=2?`${p} podi consecutivi senza gare di categoria saltate in mezzo.`:'';
  return `<section class="card"><div class="testa"><h2>Il momento</h2></div><div class="momenti">${celle.map(([n,t])=>`<div><b>${n}</b><span>${t}</span></div>`).join('')}</div>${fila?`<p class="serie">${fila}</p>`:''}</section>`;
}
function migliori(d,tutte){
  const l=(d.storico?tutte:d.ris).filter(r=>r[2]>0).slice().sort((x,y)=>((y[3]||0)-(x[3]||0))||x[2]-y[2]||y[0].localeCompare(x[0])).slice(0,5);if(!l.length)return '';
  return `<section class="card"><div class="testa"><h2>I migliori della stagione</h2></div><ol class="migliori">${l.map(r=>`<li ${garaDi(r)}><span class="p p${r[2]}">${r[2]}°</span><div><b title="${esc(bello2(r[1]))}">${esc(bello2(r[1]))}</b><small>${data(r[0])}</small></div><em>${r[3]==null?'':'+'+r[3]+' pt'}</em></li>`).join('')}</ol></section>`;
}
// ---------- funzioni del sito: confronto con l'anno prima, articoli, scheda Forma, azioni che richiedono l'accesso
function confrontoAnno(p,d){
  const prima=String(+anno-1),x=p.discipline[disciplina]?.[chiaveDi(disciplina,prima)];if(!x)return '';
  const q=quanti(gareDi(d)),w=quanti(gareDi(x));
  const righe=[['Vittorie',q.v,w.v],['Podi',q.p,w.p],['Nei primi 10',q.d,w.d]];
  if(!!d.storico===!!x.storico&&d.punti!=null&&x.punti!=null)righe.push(['Punti',d.punti,x.punti]);
  return scheda_(`Rispetto al ${chiaveDi(disciplina,prima)}`,`<table><tr><th></th><th class="dx">${stagione}</th><th class="dx">${chiaveDi(disciplina,prima)}</th><th class="dx">Diff.</th></tr>${righe.map(([n,u,v])=>`<tr><td><b>${n}</b></td><td class="dx"><b>${num(u)}</b></td><td class="dx">${num(v)}</td><td class="dx ${u>v?'su':u<v?'giu':''}">${u===v?'=':(u>v?'+':'−')+num(Math.abs(u-v))}</td></tr>`).join('')}</table>`,'tutta','tutte le gare, comprese quelle senza punti');
}
const articoli={};
function schedaArticoli(){
  const [da,a]=disciplina==='strada'?[anno+'-01-01',anno+'-12-31']:[anno+'-07-01',(+anno+1)+'-06-30'];
  const l=(articoli[id]||[]).filter(x=>{const g=String(x.pubblicata_il||'').slice(0,10);return g>=da&&g<=a});if(!l.length)return '';
  return scheda_('Articoli',`<div class="articoli">${l.map(x=>{const f=((x.foto||[])[0]||{}).url||'';return `<a href="https://italiacyclingstats.com/articolo/${encodeURIComponent(x.slug)}" target="_blank" rel="noopener">${/^https:\/\//.test(f)?`<img src="${esc(f)}" alt="" loading="lazy">`:'<span></span>'}<b>${esc(x.titolo)}</b><small>${data(String(x.pubblicata_il).slice(0,10))}</small></a>`}).join('')}</div>`,'tutta');
}
// la scheda Forma e' quella del sito (forma.js): disegna in un riquadro tenuto da parte, che si sposta nella pagina
const cassettaForma=document.createElement('div');
let formaPer='';
const formaPronta=()=>formaPer===id&&cassettaForma.querySelector('#ath-tab-f')?.hidden===false;
function caricaExtra(){
  const chi=id;
  io.api('articoli/atleta/'+encodeURIComponent(chi)).then(v=>{if(!v)return;articoli[chi]=v.articoli||[];if(chi===id&&!chiudiSopra&&articoli[chi].length)disegna()}).catch(()=>{});
  if(!window.Forma)return;
  formaPer=chi;cassettaForma.innerHTML='<i id="ath-tab-f" hidden></i><div id="ath-forma"></div>';
  // forma.js cerca i suoi elementi nel documento quando arrivano i dati
  cassettaForma.hidden=false;cassettaForma.slot='forma';io.ospite.append(cassettaForma);
  window.Forma.mountAthlete(chi).then(()=>{if(chi===id&&formaPronta()&&!chiudiSopra)disegna()});
}
const ICONE_SITO={busta:'M3 6h18v12H3zM3 7l9 7 9-7',cuore:'M12 20s-8-5-8-11a4 4 0 0 1 8-2 4 4 0 0 1 8 2c0 6-8 11-8 11z',modifica:'M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3',foto:'M3 8h4l2-3h6l2 3h4v12H3zM12 17a4 4 0 1 0 0-8 4 4 0 0 0 0 8z'};
const icona=k=>ICONE_SITO[k]?`<svg class="i" viewBox="0 0 24 24"><path d="${ICONE_SITO[k]}"/></svg>`:ic(k);
// ---------- Segui, Confronta, Condividi
const seguiti=()=>io.segue(id)?[id]:[];
function avviso(testo){document.querySelector('.avviso')?.remove();const a=document.createElement('div');a.className='avviso';a.setAttribute('role','status');a.textContent=testo;io.radice.append(a);setTimeout(()=>a.remove(),3000)}
// Condividi: la finestra del sito, con le grafiche per ogni social (condividi.js)
function condividi(){
  const {p,d,vuoto}=attuale();if(vuoto)return avviso('Nessun risultato in questa stagione da condividere');
  const righe=d.storico?[...d.ris,...d.extra].filter(r=>r[2]>0):d.ris,c=conta({ris:righe});
  window.showShareModal('atleta',{_id:p.id,cognome:p.cognome,nome:p.nome,cat:(d.categoria||p.categoria).toUpperCase(),team:d.team,punti:d.punti??0,pos:d.pos||'-',
    p1:c.v,p2:c.s,p3:c.t,p4_10:c.dieci-c.v-c.s-c.t,gare:c.dieci,photo_url:p.foto||null,
    // per il video della stagione: piazzamenti nei 10 e gare vinte (le foto si cercano quando si crea il video)
    video:{andamento:righe.filter(r=>/^\d{4}-\d{2}-\d{2}/.test(r[0])&&+r[2]>=1&&+r[2]<=10).map(r=>[r[0],+r[2]]),
      vinte:righe.filter(r=>+r[2]===1&&r[8]).sort((x,y)=>x[0]<y[0]?1:-1).map(r=>({gara_id:r[8],data:r[0],gara:r[1],atleta_id:p.id,soloTag:!!r[10]}))}});
}
function duello(a,b){
  const m=new Map(b.ris.map(r=>[r[8],r[2]]));let x=0,y=0;
  for(const r of a.ris){const p=m.get(r[8]);if(p==null||p===r[2])continue;r[2]<p?x++:y++}
  const ca=conta(a),cb=conta(b);
  const righe=a.vals?[['Vittorie',a.vals[0],b.vals[0]],['Podi',a.vals[1],b.vals[1]],['Punti',a.vals[2],b.vals[2]]]
    :[['Vittorie',ca.v,cb.v],['Podi',ca.v+ca.s+ca.t,cb.v+cb.s+cb.t],['Nei primi 10',ca.dieci,cb.dieci],['Punti',a.punti,b.punti]];
  return `<div class="duello"><div>${volto(a,'')}<b>${esc(breve(a))}</b><span class="sq">${esc(bello(a.team))}</span></div>
    <div>${x+y?`<div class="score"><b>${x}</b> – ${y}</div><div class="nota">chi è arrivato davanti<br>${x+y===1?"nell'unica gara":`nelle ${x+y} gare`} in comune</div>`:'<div class="nota">Nessuna gara<br>in comune</div>'}</div>
    <div>${volto(b,'r')}<b>${esc(breve(b))}</b><span class="sq">${esc(bello(b.team_nome))}</span></div></div>
    <div class="vs">${righe.map(([n,p,q])=>{const M=Math.max(p,q,1);return `<b>${num(p)}</b><i class="s"><u style="width:${p/M*100}%"></u></i><span>${n}</span><i class="d"><u style="width:${q/M*100}%"></u></i><b>${num(q)}</b>`}).join('')}</div>`;
}

function grafico(a,b){
  const box=document.getElementById('grafico');if(!box)return;
  const W=Math.max(260,box.clientWidth),H=220,sx=40,dx=8,su=8,giu=24;
  const mese=r=>(+r[0].slice(0,4))*12+(+r[0].slice(5,7))-1,tutti=[...a.ris,...b.ris].map(mese),m0=Math.min(...tutti),m1=Math.max(...tutti);
  const nome=i=>MESI[(m0+i)%12];
  const serie=p=>Array.from({length:m1-m0+1},(_,i)=>p.ris.filter(r=>mese(r)<=m0+i).reduce((s,r)=>s+r[3],0));
  const A=serie(a),B=serie(b),top=Math.max(...A,...B,1),passo=top>500?200:top>200?100:top>60?50:10,max=Math.ceil(top/passo)*passo;
  const X=i=>sx+(W-sx-dx)*(A.length>1?i/(A.length-1):.5),Y=v=>su+(H-su-giu)*(1-v/max);
  const linea=S=>S.map((v,i)=>`${i?'L':'M'}${X(i).toFixed(1)} ${Y(v).toFixed(1)}`).join('');
  let h=`<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Punti accumulati mese per mese">`;
  for(let v=0;v<=max;v+=passo)h+=`<path d="M${sx} ${Y(v)}H${W-dx}" stroke="var(--line)"/><text x="${sx-8}" y="${Y(v)+4}" text-anchor="end">${num(v)}</text>`;
  A.forEach((_,i)=>h+=`<text x="${X(i)}" y="${H-5}" text-anchor="middle">${nome(i)}</text>`);
  h+=`<path d="${linea(A)}L${X(A.length-1)} ${Y(0)}L${X(0)} ${Y(0)}Z" fill="var(--acc)" opacity=".1"/>`;
  for(const[S,c,p]of[[B,'var(--riv)',b],[A,'var(--acc)',a]]){h+=`<path d="${linea(S)}" fill="none" stroke="${c}" stroke-width="2.5"/>`;
    S.forEach((v,i)=>h+=`<circle cx="${X(i)}" cy="${Y(v)}" r="4" fill="#fff" stroke="${c}" stroke-width="2"><title>${esc(breve(p))}, fine ${nome(i)}: ${num(v)} punti</title></circle>`)}
  box.innerHTML=h+'</svg>';
}

const PROVE={CRONOMETRO:'cronometro',CRONOSCALATA:'cronoscalata',CICLOCROSS:'ciclocross','CRONOMETRO A SQUADRE':'crono a squadre'};
function etichetta(t){
  const dove={wc:'mondiale',eu:'europeo',it:'italiano',reg:'regionale'}[t.tipo];
  const base=t.medaglia&&t.pos>1?`${t.pos===2?'Argento':'Bronzo'} ${t.tipo==='wc'?'Mondiali':'Europei'}`:`Campione ${t.tipo==='wc'?'del mondo':dove}`;
  return (DATI[id].genere==='F'?base.replace('Campione','Campionessa'):base)+(t.regione?' '+bello(t.regione):'')+(PROVE[t.prova]?' · '+PROVE[t.prova]:'');
}
const chip=t=>`<span class="titolo t-${t.tipo}${t.medaglia?' t-p'+t.pos:''}" title="${esc(bello(t.gara))}"><i></i>${esc(etichetta(t))}</span>`;
// riga di altezza fissa sopra il nome: tricolore e titoli vinti nella stagione scelta
function maglie(p){
  const l=p.titoli.filter(t=>t.anno===stagione&&(disciplina==='ciclocross')===(t.prova==='CICLOCROSS'));
  return `<div class="maglie"><div class="tricolore" role="img" aria-label="Italia"></div>${l.slice(0,2).map(chip).join('')}${l.length>2?`<span class="titolo">+${l.length-2}</span>`:''}</div>`;
}
function albo(p){
  const anni=[...new Set(p.titoli.map(t=>t.anno))];
  return `<section class="card tutta"><div class="testa"><h2>Titoli e medaglie</h2><span class="nota">${p.titoli.length||''}</span></div>${anni.length?`<div class="albo">${anni.map(y=>`<b>${y}</b><div>${p.titoli.filter(t=>t.anno===y).map(chip).join('')}</div>`).join('')}</div>`:'<p class="vuoto">Nessun titolo regionale, italiano, europeo o mondiale registrato.</p>'}</section>`;
}
// i due riquadri strada / ciclocross, sempre presenti
function duePosizioni(p){
  return `<div class="doppia">${Object.keys(NOMI).map(k=>{const et=chiaveDi(k,anno),x=p.discipline[k]?.[et];
    const corpo=!x?'<span class="num">—</span>nessun risultato':x.pos?`<span class="num">${esc(x.pos)}°</span>${num(x.punti)} punti`:'<span class="num">—</span>non in classifica';
    return `<button data-d="${k}" class="${k===disciplina?'on':''}" aria-pressed="${k===disciplina}"><b>${NOMI[k]} ${et}</b>${corpo}</button>`}).join('')}</div>`;
}
// barra in alto: disciplina, settore, categoria, stagione
function filtri(p,categoria,anni){
  const bott=(box,l)=>document.getElementById(box).innerHTML=l.map(([t,on,dis,attr])=>`<button class="${on?'on':''}" ${attr||''} ${dis?'disabled':''}>${t}</button>`).join('');
  const attiva=disciplina;
  bott('f-disciplina',Object.keys(NOMI).map(k=>[NOMI[k],k===attiva,false,`data-d="${k}"`]));
  bott('f-settore',[['Uomini',p.genere==='M',true],['Donne',p.genere==='F',true]]);
  bott('f-categoria',['Esordienti','Allievi','Juniores','Elite-U23'].map(k=>[k,k===categoria,true]));
  document.getElementById('f-stagione').innerHTML=anni.map(y=>`<option value="${y}" ${y===anno?'selected':''}>${chiaveDi(disciplina,y)}</option>`).join('');
  document.getElementById('riassunto').textContent=[NOMI[attiva],p.genere==='M'?'Uomini':'Donne',categoria,stagione].filter(Boolean).join(' · ');
  document.querySelectorAll('[data-a]').forEach(x=>{if(x.closest('.prova'))x.setAttribute('aria-pressed',String(x.dataset.a===id))});
}
let morto=false;
// comandi dell'amministratore che nella scheda del sito stanno accanto ai titoli
function gestione(){
  const l=io.admin&&['Panoramica','Albo d’oro'].includes(scheda)?io.gestione?.()||[]:[];
  return l.length?`<section class="card tutta"><div class="testa"><h2>Gestione titoli</h2><span class="nota">solo amministratore</span></div><div class="comandi-admin">${l.map(t=>`<button data-azione="gestione:${esc(t.chiave)}">${esc(t.testo)}</button>`).join('')}</div></section>`:'';
}
function disegna(){
  if(morto)return;

  const {p,d,anni,vuoto,a,b,chiave}=attuale(),c=conta(a),g=d.galleria;
  if(scheda==='Forma'&&(disciplina!=='strada'||!formaPronta()))scheda='Panoramica';
  document.title=`${bello(p.nome)} ${bello(p.cognome)} · ICS`;
  const pin=memoria.leggi(chiave),fissata=g.findIndex(f=>f.src===pin);
  if(fissata>=0&&scheda!=='Foto')scelta=fissata;if(scelta>=g.length)scelta=0;
  const distacco=!a.pos?'':a.pos===1?`+${num(a.punti-d.secondo)} sul 2°`:(d.davanti===a.punti?`pari punti con il ${a.pos-1}°`:`${num(d.davanti-a.punti)} ${d.davanti-a.punti===1?'punto':'punti'} dal ${a.pos-1}°`);
  const dist=[['1° posto',c.v],['2° posto',c.s],['3° posto',c.t],['4°–10°',c.dieci-c.v-c.s-c.t],...(d.storico?[['Oltre il 10°',c.g-c.dieci]]:[])],M=Math.max(...dist.map(x=>x[1]),1);
  const fuori=d.storico?0:a.punti-a.ris.reduce((t,r)=>t+r[3],0);
  const tutte=[...d.ris,...d.extra].sort((x,y)=>y[0].localeCompare(x[0]));
  const vecchia=!!d.storico,inClassifica=!!d.pos;

  const vuotaFoto=`<p class="vuoto">Nessuna foto del ${stagione} nella galleria.${registrato?' Potrai caricarne una tua.':''}</p>`;
  const titolo=disciplina==='strada'?'Strada '+stagione:'Ciclocross '+stagione;
  const nomeGalleria=`Galleria ${stagione}`;
  let corpo;
  const classifica=inClassifica?`<section class="card"><div class="testa"><h2>Classifica ${a.categoria}</h2><button class="link" data-vai-a="/classifica${a.codice?'/'+a.codice:''}">Completa →</button></div><table>
      <tr><th>#</th><th>Corridore</th><th class="dx">Punti</th></tr>
      ${d.vicini.map(r=>`<tr class="${r.atleta_id===p.id?'io':''}" data-vai-a="/atleta/${encodeURIComponent(r.atleta_id)}"><td>${r.pos}</td><td class="gara"><b>${esc(breve(r))}</b><span class="sq">${esc(bello(r.team_nome))}</span></td><td class="dx"><b>${num(r.punti)}</b></td></tr>`).join('')}</table>${vecchia?'<p class="nota">Classifica finale dell\'archivio, con un sistema di punti diverso da quello attuale.</p>':''}</section>`
    :`<section class="card"><div class="testa"><h2>Classifica ${stagione}</h2></div><p class="vuoto">Non risulta in classifica in questa stagione.</p></section>`;
  const storia=`<section class="card larga"><div class="testa"><h2>Posizione anno per anno</h2><span class="nota">strada</span></div><table>
      <tr><th>Anno</th><th>Categoria</th><th class="dx">Posizione</th><th class="dx">Punti</th></tr>
      ${p.storia.map(([y,cat,pos,pt])=>`<tr class="${y===stagione?'io':''}"><td><b>${y}</b></td><td>${cat}</td><td class="dx"><b>${pos?pos+'°':'—'}</b></td><td class="dx">${pt==null?'—':num(pt)}</td></tr>`).join('')}</table></section>`;
  const sempre=['Carriera','Albo d’oro'].includes(scheda)&&p.discipline[disciplina]||scheda==='Carriera'&&!!archivioCx(p);
  if(scheda==='Forma')corpo='<div class="tutta" id="posto-forma"></div>';
  else if(vuoto&&!sempre){const altri=Object.keys(p.discipline[disciplina]||{}).sort().reverse();
    corpo=`<section class="card tutta vuoto"><p>${esc(bello(p.nome))} ${esc(bello(p.cognome))} ${Object.keys(p.discipline).length?`non ha risultati ${disciplina==='strada'?'su strada':'nel ciclocross'} nel ${stagione}`:'non ha ancora risultati registrati'}.</p>${altri.length?`<p style="margin-top:12px">Ha risultati nel ${altri.map(x=>`<button class="link" data-y="${x.slice(0,4)}">${x}</button>`).join(' · ')}</p>`:''}</section>${scheda==='Panoramica'?schedaArticoli():''}`}
  else if(scheda==='Panoramica')corpo=`
    <div class="pila"><section class="card"><div class="testa"><h2>La stagione ${stagione}</h2></div><div class="numeri">
      ${[['coppa',c.v,'Vittorie'],['podio',c.v+c.s+c.t,'Podi'],...(vecchia?[['barre',c.dieci,'Nei 10'],['bandiera',c.g,'Gare']]:[['bandiera',c.g,'A punti'],['barre',a.punti,'Punti']])].map(([i,n,t])=>`<div>${ic(i)}<span class="num">${num(n)}</span>${t}</div>`).join('')}</div></section>
    <section class="card"><div class="testa"><h2>Piazzamenti</h2><span class="nota">${c.g} ${vecchia?'gare':'gare a punti'}</span></div><div class="dist">
      ${dist.map(([t,n])=>`<span>${t}</span><i><u style="width:${n/M*100}%"></u></i><b>${n}</b>`).join('')}</div></section></div>
    ${schedaAndamento(p,d,a)}
    ${classifica}
    ${confrontoAnno(p,d)}
    ${p.titoli.length?albo(p):''}
    <section class="card larga"><div class="testa"><h2>Ultimi risultati</h2><button class="link" data-s="Risultati">Vedi tutti (${tutte.length}) →</button></div>${tabella(primeGare(tutte,12),d.team)}</section>
    <div class="pila momento">${ilMomento(d,tutte)}${migliori(d,tutte)}</div>
    ${vecchia?'':schedaRivali(d,'tutta')}
    ${inClassifica?`<section class="card duo${vecchia&&!d.rivali?.length?' tutta':''}"><div class="testa"><h2>Confronto diretto</h2><span class="nota">${a.pos===1?'con il 2°':'con chi sta davanti'}</span></div>${duello(a,b)}</section>`:''}
    ${vecchia?schedaRivali(d,inClassifica?'stretta':'tutta'):`<section class="card larga"><div class="testa"><h2>Andamento punti</h2><div class="legenda"><span><i></i>${esc(bello(a.cognome))}</span><span><i></i>${esc(b.nome?bello(b.cognome):breve(b))}</span></div></div><div id="grafico"></div>${fuori?`<p class="nota">La classifica conta ${num(fuori)} punti in più, di gare non presenti in questo elenco.</p>`:''}</section>`}
    ${g.length?`<section class="card tutta"><div class="testa"><h2>${nomeGalleria}</h2><button class="link" data-s="Media">Tutte le ${g.length} foto →</button></div>${miniature(g,6,pin)}</section>`:''}
    ${schedaVideo(p,d,'pochi')}
    ${schedaArticoli()}`;
  else if(scheda==='Risultati'){const perPos=memoria.leggi('ics-prova-ordine')==='pos',elenco=perPos?[...tutte].sort((x,y)=>(x[2]||999)-(y[2]||999)||y[0].localeCompare(x[0])):tutte;
    corpo=`<section class="card tutta"><div class="testa"><h2>Risultati ${titolo}</h2><span class="nota">${tutte.length} gare${vecchia?'':' · in grigio quelle senza punti'}</span></div><div class="scelte">${[['data','Per data'],['pos','Per piazzamento']].map(([k,n])=>`<button data-ordine="${k}" aria-pressed="${(k==='pos')===perPos}">${n}</button>`).join('')}</div>${tabella(elenco,d.team,!perPos)}</section>`}
  else if(scheda==='Albo d’oro')corpo=paginaAlbo(p);
  else if(scheda==='Statistiche')corpo=paginaStatistiche(p,d);
  else if(scheda==='Carriera')corpo=paginaCarriera(p);
  else if(scheda==='Media')corpo=paginaMedia(p,d,g,pin,nomeGalleria,vuotaFoto);
  else corpo=`<section class="card tutta vuoto">La scheda «${scheda}» non fa parte di questa prova.</section>`;
  const fissaTesta=pin&&!(p.testa||[]).some(f=>f.src===pin)?g.filter(f=>f.src===pin):[];
  const inTesta=fissaTesta.length?fissaTesta:p.testa||[];
  const bloccata=inTesta.findIndex(f=>f.src===pin);if(bloccata>=0)scelta=bloccata;if(scelta>=inTesta.length)scelta=0;
  const grande=inTesta[scelta];
  document.getElementById('pagina').innerHTML=`
  <section class="hero senza-rank${grande?' conazione':''}"><div class="sfondo" aria-hidden="true">${esc(a.cognome)}</div>
    ${grande?`<figure class="azione">${inTesta.map((f,i)=>`<img data-i="${i}" ${i===scelta?'src':'data-src'}="${esc(f.src)}" class="${i===scelta?'vista':''}" alt="${esc(bello(a.cognome))} al ${esc(bello(f.gara))}">`).join('')}</figure>`:'<figure class="azione vuota" aria-hidden="true"></figure>'}
    <div class="ritratto">${a.foto?`<img src="${esc(a.foto)}" alt="Foto di ${esc(bello(a.nome+' '+a.cognome))}">`:`<span class="mono">${ini(a)}</span><small>Foto non disponibile</small>`}</div>
    <div class="chi">${maglie(p)}<h1 translate="no">${esc(bello(a.nome))} <b>${esc(a.cognome)}</b></h1>
      <div class="squadra" ${d.team_id?`data-vai-a="/team/${encodeURIComponent(d.team_id)}"`:''}>${d.fotoTeam?`<img src="${esc(d.fotoTeam)}" alt="">`:''}<span>${esc(bello(a.team))||'—'}</span></div>
      <div class="anagrafe" translate="no">${p.nascita?`Nat${p.genere==='F'?'a':'o'} il ${nascita(p.nascita)} · ${eta(p.nascita)} anni`:p.classe?'Classe '+esc(p.classe):''}</div>
      <div class="etichette">${a.categoria?`<span class="pill">${esc(a.etichettaCategoria || a.categoria)}</span>`:''}<span>${titolo}</span>${a.pos===1?`<span class="pill">Leader della classifica</span>`:''}</div>
      <div class="social">${Object.entries(p.social).map(([k,u])=>`<a href="${esc(u)}" target="_blank" rel="noopener" aria-label="${SOCIAL[k]}" title="${SOCIAL[k]}">${ic(k)}</a>`).join('')}${p.pcs?`<a class="pcs" href="https://www.procyclingstats.com/rider/${encodeURIComponent(p.pcs)}" target="_blank" rel="noopener" title="ProCyclingStats">PCS</a>`:''}${registrato&&!Object.keys(p.social).length?'<a class="aggiungi" role="button" tabindex="0" data-azione="modifica">+ Aggiungi i tuoi social</a>':''}</div></div>
    </section>
  ${duePosizioni(p)}
  <div class="barra"><div class="tabs" role="tablist">${['Panoramica','Risultati','Media','Statistiche',...(disciplina==='strada'&&formaPronta()?['Forma']:[]),'Carriera','Albo d’oro'].map(t=>`<button role="tab" aria-selected="${t===scheda}" data-s="${t}">${t}</button>`).join('')}</div>
    <div class="azioni">${[...(io.proprio?[]:[['segui','stella',seguiti().includes(id)?'Seguito':'Segui'],['messaggio','busta','Messaggio']]),...(io.proprio||io.admin?[['modifica','modifica','Modifica'],['foto','foto','Carica foto']]:[])].map(([k,i,n])=>`<button data-azione="${k}" ${k==='segui'?`class="${seguiti().includes(id)?'segue':''}" aria-pressed="${seguiti().includes(id)}"`:''}>${icona(i)}<span>${n}</span></button>`).join('')}<button data-azione="confronta">${ic('due')}<span>Confronta</span></button><button data-azione="condividi" aria-label="Condividi">${ic('cond')}</button></div></div>
  <div class="anni" ${['Carriera','Albo d’oro','Forma'].includes(scheda)?'hidden':''}><b>Stagione</b>${anni.map(y=>`<button data-y="${y}" aria-pressed="${y===anno}">${chiaveDi(disciplina,y)}</button>`).join('')}<select id="s-anno" aria-label="Stagione">${anni.map(y=>`<option value="${y}" ${y===anno?'selected':''}>${chiaveDi(disciplina,y)}</option>`).join('')}</select></div>
  <div class="griglia">${gestione()}${corpo}</div>`;
  filtri(p,a.categoria,anni);
  if(scheda==='Forma')document.getElementById('posto-forma').innerHTML='<slot name="forma"></slot>';
  mostra(scelta);graficoClassifica();if(!vecchia&&!vuoto)grafico(a,b);
}
// cambia la foto in testata senza ridisegnare la pagina
function mostra(i){
  const n=document.querySelectorAll('.azione img').length,f=i<n;if(!f)return;scelta=i;
  document.querySelectorAll('.azione img').forEach(x=>{const k=+x.dataset.i;if((k===i||k===(i+1)%n)&&x.dataset.src){x.src=x.dataset.src;delete x.dataset.src}x.classList.toggle('vista',k===i)});
}
// rotazione ogni 5 secondi: ferma se la foto è fissata, col mouse sulla testata o con le animazioni ridotte
const calma=matchMedia('(prefers-reduced-motion: reduce)');
let ultimo=Date.now();
const giro=setInterval(()=>{
  const {chiave}=attuale(),n=document.querySelectorAll('.azione img').length;
  if(n<2||chiudiSopra||document.getElementById('share-overlay')||calma.matches||document.hidden||memoria.leggi(chiave)||Date.now()-ultimo<5000)return;
  ultimo=Date.now();mostra((scelta+1)%n);
},500);
io.radice.addEventListener('click',e=>{
  const va=e.target.closest('[data-vai-a]');if(va&&!chiudiSopra){io.vai(va.dataset.vaiA);return}
  const q=s=>e.target.closest(s),a=q('[data-a]'),s=q('[data-s]'),f=q('[data-f]'),d=q('[data-d]'),pin=q('[data-pin]'),y=q('[data-y]'),me=q('[data-mese]'),an=q('[data-anno]'),vai=q('[data-vai]'),md=q('[data-media]'),foto_=q('[data-apri]'),vid=q('[data-video]'),az=q('[data-azione]');
  if(az){const k=az.dataset.azione;if(k==='condividi')return condividi();Promise.resolve(io.azione(k,DATI[id])).then(()=>disegna());return}
  const ord=q('[data-ordine]');if(ord){memoria.scrivi('ics-prova-ordine',ord.dataset.ordine);return disegna()}
  if(foto_)return apriFoto(+foto_.dataset.apri);
  if(vid)return apriVideo(vid.dataset.video,vid.dataset.titolo);
  if(md){memoria.scrivi('ics-prova-media',md.dataset.media);disegna()}
  if(me){memoria.scrivi('ics-prova-mese',me.dataset.mese);disegna()}
  if(an){memoria.scrivi('ics-prova-anno',an.dataset.anno);disegna()}
  if(vai){anno=vai.dataset.vai.slice(0,4);scheda='Panoramica';scelta=0;disegna()}
  if(y){anno=y.dataset.y;scelta=0;ultimo=Date.now();disegna()}
  if(a){id=a.dataset.a;disciplina=a.dataset.poi||'strada';anno=null;scheda='Panoramica';scelta=0;history.replaceState(null,'','#'+id);ultimo=Date.now();disegna()}
  if(d){const k=d.dataset.d;if(k!==disciplina){disciplina=k;scelta=0}ultimo=Date.now();disegna()}
  if(s){scheda=s.dataset.s;disegna()}
  const punto=e.target.closest('[data-info]');
  if(punto){const t=document.querySelector('.dettaglio');if(t){t.textContent=punto.dataset.info;t.title=punto.dataset.info}}
  if(f){ultimo=Date.now();mostra(+f.dataset.f);if(!f.closest('.comandi'))scrollTo({top:0,behavior:'smooth'})}
  if(pin){const x=attuale();memoria.scrivi(x.chiave,pin.dataset.pin==='si'?x.d.galleria[scelta].src:null);ultimo=Date.now();disegna()}
});
document.getElementById('f-stagione').onchange=e=>{anno=e.target.value;scelta=0;disegna()};
io.radice.addEventListener('change',e=>{if(e.target.id==='s-anno'){anno=e.target.value;scelta=0;ultimo=Date.now();disegna()}});
let largo=innerWidth;const misura=()=>{if(innerWidth!==largo){largo=innerWidth;const x=attuale();graficoClassifica();if(!x.vuoto)grafico(x.a,x.b)}};addEventListener('resize',misura);
disegna();caricaExtra();
return{ridisegna(){if(!chiudiSopra&&!window.document.getElementById('share-overlay'))disegna()},smonta(){morto=true;clearInterval(giro);removeEventListener('resize',misura);chiudiSopra?.();window.document.querySelector('.avviso')?.remove()}};

};
