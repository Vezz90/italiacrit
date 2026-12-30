// Lettura di un elenco iscritti / partenti da PDF o foto (solo amministratore): istruzioni per l'AI e controllo di cio' che risponde.
// La risposta e' a righe di testo e non JSON: un elenco puo' avere centinaia di corridori e cosi' costa e dura la meta'.
'use strict';
const CAT = /^(ELI|JUN|AL|ES1|ES2|ES)_[MF]$/, CAT_FINALE = /^(ELI|JUN|AL|ES1|ES2)_[MF]$/;
const MAX_RIGHE = 1500;

const ISTRUZIONI = `Questi file contengono l'elenco degli ISCRITTI o dei PARTENTI di una gara di ciclismo italiana (strada o ciclocross). Trascrivi i corridori delle sole categorie agonistiche.

Codici di categoria:
- ES1 = Esordienti 1° anno (sigle ES1, ED1), ES2 = Esordienti 2° anno (ES2, ED2), ES = Esordienti senza anno indicato
- AL = Allievi / Allieve, 1° e 2° anno insieme (AL, AL1, AL2, DA, DA1, DA2)
- JUN = Juniores (JU, JUN, DJ)
- ELI = Elite, Under 23, Open (EL, UN, U23, OPEN, DE, DU)
Dopo il codice "_M" per gli uomini e "_F" per le donne: AL_F = Donne Allieve.

NON trascrivere le categorie amatoriali o non agonistiche: Master (M1...M8, MW), Amatori, Elite Sport, Debuttanti, Veterani, Gentlemen, Junior Sport, Primavera, Donne Junior amatoriali, Giovanissimi (G1...G6), Promozionali, Cicloturisti, e-bike. Elencale soltanto, una per riga, precedute da "!".

Rispondi SOLO con righe di testo, senza markdown e senza commenti:
#AL_M
1|ROSSI MARIO|G.S. ESEMPIO|ITA|AL2
2|DE BIANCHI LUCA|VENETO|ITA|AL1
#ES1_F
...
!MASTER 1
#FINE

Ogni riga e': numero di gara|COGNOME NOME|squadra|nazione|sigla della categoria come scritta nel documento.
Regole:
- Trascrivi esattamente nomi e squadre come sono scritti, senza correggere, completare o inventare. Campo mancante o illeggibile: lascialo vuoto. Nazione: tre lettere, vuota se non scritta.
- La squadra e' quella con cui il corridore e' iscritto (puo' essere una rappresentativa regionale). NON trascrivere licenze, tessere, codici UCI, date o anni di nascita, telefoni.
- Se lo stesso elenco compare due volte nel documento (per esempio prima per categoria e poi per societa'), trascrivi ogni corridore UNA volta sola.
- Se il documento non e' un elenco di corridori, scrivi solo #FINE.
- Termina sempre con #FINE.`;

const pulito = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f<>|]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// testo dell'AI -> { categorie: [{ codice, righe: [{ bib, nome, squadra, naz, gruppo }] }], scartate: [...], completo }
function analizza(testo) {
  const per = new Map(), scartate = new Set(), viste = new Set();
  let cat = '', completo = false;
  for (const grezza of String(testo || '').split('\n')) {
    const l = grezza.trim();
    if (!l || l.startsWith('```')) continue;
    if (/^#\s*FINE/i.test(l)) { completo = true; continue; }
    if (l[0] === '#') { const c = l.slice(1).split('|')[0].trim().toUpperCase(); cat = CAT.test(c) ? c : ''; if (!cat) scartate.add(pulito(l.slice(1), 60)); continue; }
    if (l[0] === '!') { const n = pulito(l.slice(1), 60); if (n) scartate.add(n); continue; }
    if (!cat) continue;
    const [bib, nome, squadra, naz, gruppo] = l.split('|').map(x => x.trim());
    const n = pulito(nome, 80).toUpperCase();
    if (n.length < 3) continue;
    const numero = /^\d{1,4}$/.test(bib) ? +bib : null, k = `${cat}|${n}|${numero}`;
    if (viste.has(k)) continue;
    viste.add(k);
    if (!per.has(cat)) per.set(cat, []);
    per.get(cat).push({ bib: numero, nome: n, squadra: pulito(squadra, 120).toUpperCase(), naz: /^[A-Z]{3}$/i.test(naz || '') ? naz.toUpperCase() : '', gruppo: pulito(gruppo, 12).toUpperCase() });
  }
  return { categorie: [...per].map(([codice, righe]) => ({ codice, righe })), scartate: [...scartate].filter(Boolean), completo };
}

// indirizzo https pulito, oppure '' (chi scrive "www.sito.it" intende https)
function indirizzo(s) {
  let u = String(s || '').trim();
  if (!u) return '';
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) u = 'https://' + u;
  try { const x = new URL(u.replace(/^http:/i, 'https:')); return x.protocol === 'https:' && x.hostname.includes('.') && !x.username && !x.password && x.href.length <= 1000 ? x.href : ''; } catch (_) { return ''; }
}

// quello che manda la finestra dell'amministratore -> { fonte, righe } nel formato di data/elenchi-fonti.json; lancia Error con un messaggio leggibile
function controllaElenco(corpo) {
  const f = (corpo && corpo.fonte) || {}, nome = pulito(f.nome, 80), url = indirizzo(f.url);
  if (!nome) throw new Error('Scrivi il nome della fonte');
  if (f.url && !url) throw new Error('Il link della fonte non è valido');
  const l = Array.isArray(corpo.righe) ? corpo.righe : [];
  if (!l.length) throw new Error('L’elenco è vuoto');
  if (l.length > MAX_RIGHE) throw new Error('L’elenco è troppo lungo');
  const righe = l.map(r => {
    if (!CAT_FINALE.test(String(r && r.cat))) throw new Error('C’è una categoria da scegliere');
    const n = pulito(r.nome, 80).toUpperCase();
    if (n.length < 3) throw new Error('C’è un corridore senza nome');
    const o = { cat: r.cat, gruppo: pulito(r.gruppo, 12).toUpperCase(), bib: Number.isInteger(r.bib) && r.bib >= 0 && r.bib <= 9999 ? r.bib : null, nome: n,
      atleta_id: /^[\w-]{2,140}$/.test(String(r.atleta_id || '')) ? r.atleta_id : null, squadra: pulito(r.squadra, 120).toUpperCase() };
    if (/^[A-Z]{3}$/.test(r.naz || '') && r.naz !== 'ITA') o.naz = r.naz;
    return o;
  });
  return { fonte: { nome, ...(url ? { url } : {}) }, righe };
}

module.exports = { ISTRUZIONI, analizza, controllaElenco, indirizzo, pulito };
