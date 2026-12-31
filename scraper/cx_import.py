#!/usr/bin/env python
"""
Importer CICLOCROSS da federciclismo.it (sito pubblico, nessun login).

  - calendario: https://www.federciclismo.it/ricerca-gare/?site=ciclocross_it&mese=MM&anno2=YYYY
  - risultati:  pagina dettaglio-gara (classifiche in tabella HTML: Pos, Cat., Cod. FCI, Nome Atleta, Club)

Stagione ciclocross = a cavallo d'anno. Una data appartiene alla stagione che INIZIA nell'anno N
se cade tra il 1 luglio N e il 30 giugno N+1 (cartella "2026-27", etichetta "2026/27").

Categorie: stesse 10 della strada (ES1/ES2/AL/JUN/ELI, M e F). La categoria si ricava dal NOME DEL GRUPPO
di classifica (che e' gia' la categoria passata a ottobre), NON dalla colonna "Cat." (che e' la categoria
dell'anno prima). I gruppi OPEN valgono ELI. Giovanissimi, Master e altro restano fuori e finiscono in review.json.

Le gare recenti che la FCI non ha ancora pubblicato si leggono da segreteriagare.it (cx_segreteriagare.py): righe con
"fonte": "segreteriagare", sostituite da quelle FCI categoria per categoria appena escono. Restano nei posti che la FCI lascia
vuoti: gli stranieri non li pubblica. Allo stesso modo si aggiungono i corridori di cx_integrazioni.json, presi da altre
classifiche ufficiali (es. trevisomtb.it, che si legge solo dal browser).

Uscita (cartella data/ciclocross/<stagione>/):
  calendar.json   gare del calendario (ciclocross, team relay, gravel segnalato)
  results.json    una riga per piazzamento, con team DELLA GARA (non quello di strada). Le staffette (Team Relay) ci stanno
                  con "staffetta": true: gara mista, ognuno con la sua categoria e la posizione della squadra
  athletes.json   per codice FCI: atleta_id, genere, ultima categoria/club
  review.json     gruppi non mappati, omonimi (stesso nome, piu codici FCI), doppioni nella stessa gara

Uso:
  python scraper/cx_import.py                     stagione corrente, aggiorna data/ciclocross/
  python scraper/cx_import.py --season=2026       stagione 2026/27
  python scraper/cx_import.py --out=/percorso     scrive altrove (prove)
  python scraper/cx_import.py --refresh-days=14   riscarica i dettagli delle gare piu' recenti di N giorni
"""
import sys, re, json, time, datetime, unicodedata, collections
from pathlib import Path

import requests
from bs4 import BeautifulSoup

ROOT = Path(__file__).resolve().parent.parent
BASE = 'https://www.federciclismo.it/ricerca-gare/'
MESI = {'GENNAIO': 1, 'FEBBRAIO': 2, 'MARZO': 3, 'APRILE': 4, 'MAGGIO': 5, 'GIUGNO': 6, 'LUGLIO': 7, 'AGOSTO': 8,
        'SETTEMBRE': 9, 'OTTOBRE': 10, 'NOVEMBRE': 11, 'DICEMBRE': 12}

S = requests.Session()
S.headers['User-Agent'] = 'Mozilla/5.0 (compatible; italiacrit-cx-import)'


def get(url, tries=3):
    for i in range(tries):
        try:
            r = S.get(url, timeout=25)
            if r.status_code == 200:
                r.encoding = 'utf-8'
                return r.text
        except Exception:
            pass
        time.sleep(2 * (i + 1))
    return None


def avanza(fase, fatto, totale):
    """Avanzamento per il pannello scraper (server/logs/, fuori da git)."""
    try:
        d = ROOT / 'server' / 'logs'; d.mkdir(parents=True, exist_ok=True)
        (d / 'avanzamento-cx_import.py.json').write_text(json.dumps({'fase': fase, 'fatto': fatto, 'totale': totale, 'quando': time.time()}), encoding='utf-8')
    except Exception:
        pass


# ── Stagione ─────────────────────────────────────────────────────────────────
def season_start(data_iso):
    y, m = int(data_iso[:4]), int(data_iso[5:7])
    return y if m >= 7 else y - 1


def season_key(start):
    return f'{start}-{str(start + 1)[2:]}'


# ── Normalizzazione ──────────────────────────────────────────────────────────
def norm_txt(s):
    s = unicodedata.normalize('NFD', (s or '').replace('�', '°')).encode('ascii', 'ignore').decode().upper()
    return re.sub(r'\s+', ' ', re.sub(r'[^A-Z0-9 ]', ' ', s)).strip()


def atleta_id(nome):
    """Stessa regola delle schede esistenti: COGNOME NOME -> COGNOME_NOME (apostrofi e spazi -> _)."""
    s = unicodedata.normalize('NFD', nome or '').encode('ascii', 'ignore').decode().upper()
    return re.sub(r'[^A-Z0-9]+', '_', s).strip('_')


# Esclusioni "forti" (valgono sempre) e "deboli" (sigle tipo F1/M2, valide SOLO se il gruppo non nomina
# una categoria giovanile: "Allievi M1", "Esordienti F2" sono categorie vere, non Master).
FUORI_FORTE_RE = re.compile(r'MASTER|FASCIA|GIOVANISSIM|\bG[1-6]\b|G6|WOM[AE]N SPORT|\bW\d\b|\bMW\b|\bMF\d\b|SUPERGENTLEMEN|ELMT|JMT|EWS|JWS|GENERALE|MISTA|COPPIA|STAFFETTA|RELAY|HANDBIKE|DISABIL|PARACIC|AMATORI|CICLOAMATORI|CICLOTURIST')
# "WOMAN"/"WOMEN" da solo e' Master, ma "Open Woman", "Junior Woman", "Women Elite - U23" sono agoniste (Brugherio 26/10/2024, Terralba 7/12/2025)
FUORI_DEBOLE_RE = re.compile(r'WOM[AE]N|\bF\d\b|\bM\d{1,2}\b|\bM\d-M\d')
CAT_PAROLA_RE = re.compile(r'ESORDIENT|\bESO\b|\bED\d|\bES\d|ALLIEV|\bAL\d?\b|\bDA\d?\b|\bAM\d|\bALL\b|JUNIOR|\bJUN?\b|\bDJ\b|\bJM\b|OPEN|\bOPM\b|\bOPF\b|\bOM\b|\bOF\b|ELITE|UNDER')
FEMM_GRUPPO_RE = re.compile(r'DONN|FEMM|WOM[AE]N|\bWJ\b|\bOPW\b|\bDUN\b|\bDJU\b|^ESD$|\bAD\d\b|CLASSIFICA ED$|^OP F$|^ES ?\d.* F$|\bED\d?\b|\bDA\d?\b|\bDJ\b|\bDU\b|\bDE\b|\bOPF\b|\bOF\b|\bAF\d?\b|\bEF\d?\b|\bJF\b|(ESORDIENTI|ALLIEVI|JUNIOR\w*|OPEN|ELITE|UNDER 23|ESO|ALL) ?F\b')
FEMM_CAT = {'DA', 'DJ', 'DU', 'DE', 'ED', 'G6F', 'G5F', 'G4F', 'G3F', 'G2F', 'G1F'}


def genere(gruppo_n, cat):
    # Gruppi con sigla compatta (ES1, ES2, ED1, ED2): in alcune gare la FCI scambia le sigle del 2° anno (es. Legnago: "ED2" con
    # soli maschi, "ES2" con sole donne). Qui il genere lo dice la colonna Cat. (ED / G6F... = donne, ES / G6M... = uomini).
    if re.fullmatch(r'E[DS]\d?', (gruppo_n or '').strip()) and (cat or '').strip():
        return 'F' if (cat or '').upper() in FEMM_CAT else 'M'
    if FEMM_GRUPPO_RE.search(gruppo_n):
        return 'F'
    if (cat or '').upper() in FEMM_CAT:
        return 'F'
    return 'M'


def mappa_categoria(gruppo, cat):
    """-> (codice a 10 categorie | None se fuori, nota). nota: 'anno_incerto' | 'non_riconosciuto' | None"""
    g = norm_txt(gruppo)
    if FUORI_FORTE_RE.search(g):
        return None, None
    if FUORI_DEBOLE_RE.search(g) and not CAT_PAROLA_RE.search(g):
        return None, None
    s = genere(g, cat)
    if re.search(r'ESORDIENT|\bESO\b|\bED ?\d|\bES ?\d|^E[SD]D?$|CLASSIFICA E[SD]$', g):
        y = None
        if re.search(r'\b1\s*(?:E|\+|/|-|,)?\s*2\b|\bI\s*E\s*II\b', g):   # anche "1° + 2°" (Valsacross 1/11/2026)
            return f'ES1_{s}', 'anno_incerto'  # un solo gruppo per entrambi gli anni: non separabile
        m = (re.search(r'(?:ES|ED|ESO|ESORDIENT[IE]?)\s*[MF]?\s*([12])\b', g) or re.search(r'\b([12])\s*ANNO', g)
             or re.search(r'\b[MF]([12])\b', g) or re.search(r'\b(?:DONNA|DONNE|FEMMINILE|MASCHILE)\s*([12])\b', g))
        if m:
            y = int(m.group(1))
        elif re.search(r'\bII\b', g):
            y = 2
        elif re.search(r'\bI\b', g):
            y = 1
        if y is None:
            return f'ES1_{s}', 'anno_incerto'
        return f'ES{y}_{s}', None
    if re.search(r'ALLIEV|\bAL\d?\b|\bDA\d?\b|\bAM\d|\bALL\d?\b|\bAD\d\b', g):
        return f'AL_{s}', None
    if re.search(r'JUNIOR|\bJUN?\b|\bDJ\b|\bJM\b|\bMJ\b|\bWJ\b|\bDJU\b|^J (UOMINI|DONNE)$', g):
        return f'JUN_{s}', None
    if re.search(r'OPEN|\bOPM\b|\bOPF\b|\bOM\b|\bOF\b|ELITE|UNDER|\bDU\b|\bDE\b|\bDONNE\b|\bEL\b|\bUN\b|\bOP [MF]\b|\bD?UN ?23\b|\bU23\b|\bDUN\b|\bOPEM\b|\bOPW\b', g):
        return f'ELI_{s}', None
    return None, 'non_riconosciuto'


def dividi_esordienti_insieme(results):
    """Alcune gare hanno un solo gruppo per Esordienti 1° e 2° anno ("Esordienti 1 e 2 anno", "Esordienti"...): finora andavano
    tutti nel 1° anno, anche i ragazzi del 2° (punti e piazzamenti tra i 1° anno). Ognuno va nel suo anno: quello delle altre gare
    della stagione; se non ne ha, dalla tessera quando la colonna Cat. e' la categoria dell'anno prima (G6 = 1° anno, ES/ED = 2°),
    altrimenti l'anno di almeno l'80% del gruppo (molte gare hanno solo il 2° anno), altrimenti il 1°. La posizione diventa l'ordine d'arrivo dentro il proprio anno; quella del gruppo resta in pos_gruppo."""
    chi = lambda r: r.get('cod_fci') or r['atleta_id']
    incerta = lambda r: (r['cat'][:3] in ('ES1', 'ES2') and not r.get('staffetta')
                         and mappa_categoria(r['gruppo'], r.get('cat_fci'))[1] == 'anno_incerto')
    g6 = lambda r: str(r.get('cat_fci') or '').upper().startswith('G6')
    storia, tessere = collections.defaultdict(collections.Counter), collections.Counter()
    for r in results:
        if r['cat'][:3] in ('ES1', 'ES2') and not r.get('staffetta') and not incerta(r):
            storia[chi(r)][r['cat'][:3]] += 1
            tessere[(r['cat'][:3], g6(r))] += 1
    tessera_anno_prima = tessere[('ES1', True)] > tessere[('ES1', False)] and tessere[('ES2', False)] > 10 * tessere[('ES2', True)]
    gruppi = collections.defaultdict(list)
    for r in results:
        if incerta(r):
            gruppi[(r['gara'], r['gruppo'], r['cat'][-1])].append(r)
    spostati = 0
    for (gara, gruppo, sesso), righe in gruppi.items():
        noti = {id(r): storia[chi(r)].most_common(1)[0][0] for r in righe if storia.get(chi(r))}
        quanti = collections.Counter(noti.values())
        # chi non ha altre gare: la tessera se dice l'anno, altrimenti l'anno di quasi tutto il gruppo (gare di soli 2° anno), altrimenti il 1°
        prevalente = next((a for a, n in quanti.items() if n >= 0.8 * len(noti)), 'ES1') if noti else 'ES1'
        for r in righe:
            anno = noti.get(id(r)) or (('ES1' if g6(r) else 'ES2') if tessera_anno_prima and r.get('cat_fci') else prevalente)
            spostati += anno == 'ES2'
            r['cat'] = f'{anno}_{sesso}'
        for anno in ('ES1', 'ES2'):
            numeriche = [r for r in righe if r['cat'][:3] == anno and str(r.get('pos_gruppo', r['pos'])).isdigit()]
            numeriche.sort(key=lambda r: int(r.get('pos_gruppo', r['pos'])))
            for i, r in enumerate(numeriche, 1):
                r['pos_gruppo'] = r.get('pos_gruppo', r['pos'])
                r['pos'] = str(i)
    if spostati:
        print(f'  Esordienti con 1° e 2° anno insieme: {spostati} corridori messi nel 2° anno, in {len(gruppi)} classifiche', flush=True)
    return spostati


def correggi_anni_esordienti(results):
    """La FCI a volte pubblica gli Esordienti con le classifiche del 1° e del 2° anno scambiate (Legnaro 13/12/2026: i 41 del
    gruppo "1° anno" avevano corso tutta la stagione nel 2°, i 30 del "2° anno" nel 1°). Se in una gara, per lo stesso sesso, quasi
    tutti i corridori di ciascuno dei due gruppi nelle altre gare della stagione stanno nell'altro anno, le due classifiche si
    scambiano. Servono almeno 5 corridori gia' visti per gruppo: a inizio stagione o con pochi dati non si tocca niente."""
    chi = lambda r: r.get('cod_fci') or r['atleta_id']
    esord = [r for r in results if r['cat'][:3] in ('ES1', 'ES2') and not r.get('staffetta')]
    storia = collections.defaultdict(collections.Counter)   # corridore -> {(gara, anno): righe}
    for r in esord:
        storia[chi(r)][(r['gara'], r['cat'][:3])] += 1
    gare = collections.defaultdict(list)
    for r in esord:
        gare[(r['gara'], r['cat'][-1])].append(r)
    scambiate = []
    for (gara, sesso), righe in gare.items():
        def altro_anno(anno):
            visti = altri = 0
            for r in righe:
                if r['cat'][:3] != anno:
                    continue
                c = collections.Counter()
                for (g, a), n in storia[chi(r)].items():
                    if g != gara:
                        c[a] += n
                if c:
                    visti += 1
                    altri += c.most_common(1)[0][0] != anno
            return visti, altri
        v1, a1 = altro_anno('ES1')
        v2, a2 = altro_anno('ES2')
        if v1 >= 5 and v2 >= 5 and a1 >= 0.8 * v1 and a2 >= 0.8 * v2:
            for r in righe:
                r['cat'] = ('ES2_' if r['cat'][:3] == 'ES1' else 'ES1_') + sesso
            scambiate.append((gara, righe[0]['data'], sesso, v1, a1, v2, a2))
    for x in scambiate:
        print('  Esordienti 1° e 2° anno scambiati dalla FCI, corretti: gara %s del %s (%s) %d/%d e %d/%d' % x, flush=True)
    return scambiate


# ── Staffette ───
# Categoria di chi corre una staffetta: quella delle sue altre gare della stagione; se non ne ha, dalla colonna «Cat.»
STAFFETTA_CAT = {'ES': 'ES1', 'ED': 'ES1', 'AL': 'AL', 'DA': 'AL', 'JU': 'JUN', 'JUN': 'JUN', 'DJ': 'JUN', 'EL': 'ELI', 'UN': 'ELI', 'DE': 'ELI', 'DU': 'ELI'}


STAFFETTA_RE = re.compile(r'\bRELAY\b|\bSTAFFETT[AE]\b')


def separa_staffetta(g, classifiche):
    """La FCI a volte mette il Team Relay dentro una gara "Ciclocross" (San Fior 27/12/2026, campionati italiani giovanili).
    -> (classifiche individuali, gara della staffetta | None, classifiche della staffetta). Con le prove individuali la staffetta
    diventa una gara a parte: numero FCI + "R". Se la gara e' solo la staffetta resta lei, segnata come Team Relay."""
    rel = [c for c in classifiche if c['righe'] and STAFFETTA_RE.search(norm_txt(c['gruppo']))]
    if not rel and STAFFETTA_RE.search(norm_txt(g['nome'])):   # "Classifica di Gara", "Agonisti": senza categoria e con piu' corridori per posto
        rel = [c for c in classifiche if mappa_categoria(c['gruppo'], '')[0] is None and len({x['pos'] for x in c['righe']}) < len(c['righe'])]
    ind = [c for c in classifiche if c not in rel]
    rel = [c for c in rel if not re.search(r'MASTER|AMATOR', norm_txt(c['gruppo']))]
    if not rel:
        return ind, None, []
    if STAFFETTA_RE.search(norm_txt(g['nome'])) and not any(c['righe'] for c in ind):
        return [], {**g, 'tipo_gara': 'Team Relay'}, rel
    return ind, {**g, 'fci_id': g['fci_id'] + 'R', 'nome': f"TEAM RELAY - {g['nome']}", 'classe': 'Team Relay Ciclocross', 'tipo_gara': 'Team Relay'}, rel


def righe_staffetta(rid, data, classifiche):
    """Piu' corridori per posizione; la categoria si assegna dopo, quando si conoscono tutte le gare."""
    return [{'gara': rid, 'data': data, 'gruppo': c['gruppo'], 'pos': x['pos'], 'cod_fci': x['cod_fci'], 'atleta_id': atleta_id(x['nome']),
             'nome': x['nome'], 'club': x['club'], 'cat_fci': x['cat_fci'], 'staffetta': True} for c in classifiche for x in c['righe']]


def categorie_staffetta(staffette, results):
    """Righe delle staffette complete di categoria; Master, Giovanissimi e sigle sconosciute restano fuori."""
    note = {}
    for r in sorted(results, key=lambda r: r['data']):
        if not r.get('staffetta'):
            note[r['cod_fci']] = r['cat']
    out = []
    for r in staffette:
        cat = r.get('cat') or note.get(r['cod_fci'])
        if not cat:
            sigla = (r.get('cat_fci') or '').upper()
            base = STAFFETTA_CAT.get(sigla)
            cat = f"{base}_{'F' if sigla in FEMM_CAT else 'M'}" if base else None
        if cat:
            out.append({**r, 'cat': cat})
    return out


def integra_staffette_regionali(calendario, results, blocchi):
    """Ordini regionali verificati: affiliazione del corridore distinta dalla rappresentativa.
    Integra una staffetta assente o parziale, senza sovrascrivere una successiva rettifica.
    DNF solo nella scheda della gara, escluso dalle righe che assegnano posizioni/punti.
    """
    for blocco in blocchi:
        gara, righe = blocco['gara'], blocco['righe']
        rid = gara['fci_id']
        padre = rid.rstrip('R')
        if not any(g['fci_id'] == padre for g in calendario):
            continue
        esistenti = [r for r in results if r['gara'] == rid]
        dati = {r['cod_fci']: r for r in righe}
        if any(r['cod_fci'] not in dati or str(r['pos']) != str(dati[r['cod_fci']]['pos']) for r in esistenti):
            print(f'{rid}: ordine staffetta regionale diverso dalla fonte integrata, mantenuto per verifica', flush=True)
            continue
        # I club del file sono quelli al momento della gara, non le rappresentative.
        results[:] = [r for r in results if r['gara'] != rid]
        results.extend(dict(r) for r in righe)
        calendario[:] = [g for g in calendario if g['fci_id'] != rid]
        i = next(i for i, g in enumerate(calendario) if g['fci_id'] == padre)
        calendario.insert(i + 1, dict(gara))


def aggiungi_staffette_passate(calendario, results, atleti, blocco):
    """Team Relay delle stagioni passate che si saltavano (cx_staffette_passate.json): si aggiungono solo se la gara non c'e' ancora.
    Nello stesso file, "individuali": righe di singoli corridori che mancavano in gare gia' presenti; "posizioni": ordini d'arrivo corretti.
    -> True se e' cambiato qualcosa."""
    righe_gia = {r['gara'] for r in results}
    posto = {g['fci_id']: i for i, g in enumerate(calendario)}
    nuove = [g for g in blocco['gare'] if g['fci_id'] not in righe_gia]
    for g in sorted(nuove, key=lambda g: -posto.get(g['fci_id'].rstrip('R'), len(calendario))):
        if g['fci_id'] in posto:
            calendario[posto[g['fci_id']]] = g
        else:
            calendario.insert(posto.get(g['fci_id'].rstrip('R'), len(calendario) - 1) + 1, g)
    ids = {g['fci_id'] for g in nuove}
    for r in blocco['righe']:
        if r['gara'] not in ids:
            continue
        results.append(r)
        a = atleti.setdefault(r['cod_fci'], {'atleta_id': r['atleta_id'], 'nome': r['nome'], 'n_gare': 0,
                                             'genere': r['cat'][-1], 'categoria': r['cat'], 'club': r['club']})
        a['n_gare'] += 1
    # risultati individuali saltati in gare gia' presenti (donne Open e Juniores scambiate per Master)
    gara = {g['fci_id']: g for g in calendario}
    gia = {(r['gara'], r['cod_fci']) for r in results}
    mancanti = [r for r in blocco.get('individuali', []) if r['gara'] in gara and (r['gara'], r['cod_fci']) not in gia]
    for r in mancanti:
        results.append(r)
        gara[r['gara']]['n_righe'] = gara[r['gara']].get('n_righe', 0) + 1
        if r['cod_fci'] in atleti:
            atleti[r['cod_fci']]['n_gare'] += 1
    # posizioni corrette dalla Federazione dopo l'importazione: {gara: {codice FCI: posizione}}
    corrette = 0
    for r in results:
        pos = blocco.get('posizioni', {}).get(r['gara'], {}).get(r['cod_fci'])
        if pos and str(r['pos']) != pos and not r.get('staffetta'):
            r['pos'] = pos
            corrette += 1
    return bool(nuove or mancanti or corrette)


# ── Calendario ───────────────────────────────────────────────────────────────
def calendario_mese(anno, mese):
    out = {}
    for pagina in range(1, 40):
        t = get(f'{BASE}?site=ciclocross_it&mese={mese:02d}&anno2={anno}&pagina={pagina}')
        if not t:
            break
        soup = BeautifulSoup(t, 'html.parser')
        cards = soup.select('a.wp-race-info')
        if not cards:
            break
        for c in cards:
            m = re.search(r'raceid=(\d+)', c.get('href', ''))
            if not m:
                continue
            rid = m.group(1)
            g = lambda sel: (c.select_one(sel).get_text(' ', strip=True) if c.select_one(sel) else '')
            mon = g('.fci-race-month').upper()
            if mon not in MESI or not g('.fci-race-day').isdigit() or not g('.fci-race-year').isdigit():
                continue
            data = f"{g('.fci-race-year')}-{MESI[mon]:02d}-{int(g('.fci-race-day')):02d}"
            cls = re.search(r'Classe:\s*(.*)', g('.wp-race-id-class'))
            out[rid] = {'fci_id': rid, 'data': data, 'nome': g('.wp-race-details'),
                        'classe': cls.group(1).strip() if cls else '',
                        'regione': g('.wp-race-location strong'), 'luogo': g('.wp-race-location span')}
        # il sito ripete l'ultima pagina oltre la fine: ci si ferma a "Pagina X di X"
        summ = soup.select_one('.fci-race-summary')
        mp = re.search(r'Pagina\s+(\d+)\s+di\s+(\d+)', summ.get_text(' ', strip=True)) if summ else None
        if mp and int(mp.group(1)) >= int(mp.group(2)):
            break
        time.sleep(0.4)
    return out


# ── Dettaglio gara ───────────────────────────────────────────────────────────
def dettaglio(rid):
    t = get(f'{BASE}dettaglio-gara/?raceid={rid}&site=ciclocross_it')
    if not t:
        return None
    soup = BeautifulSoup(t, 'html.parser')
    txt = soup.get_text('\n', strip=True)
    info = {}
    for k in ['Categoria', 'Categorie Ammesse', 'Categoria Geografica', 'Tipo di Gara']:
        m = re.search(re.escape(k) + r':\s*\n?([^\n]+)', txt)
        info[k] = m.group(1).strip() if m else None
    classifiche = []
    for b in soup.find_all('button', class_='race-accordion'):
        panel = b.find_next_sibling()
        tb = panel.find('table') if panel else None
        if not tb:
            continue
        heads = [h.get_text(strip=True) for h in tb.select('thead th')]
        if 'Nome Atleta' not in heads:
            continue
        rows = []
        for tr in tb.select('tbody tr'):
            c = [td.get_text(' ', strip=True) for td in tr.find_all('td')]
            if len(c) >= 5:
                rows.append({'pos': c[0], 'cat_fci': c[1], 'cod_fci': c[2], 'nome': c[3], 'club': c[4]})
        classifiche.append({'gruppo': b.get_text(strip=True), 'righe': rows})
    return {'info': info, 'classifiche': classifiche, 'scheda': scheda_testo(txt)}


def scheda_testo(txt):
    """La scheda della gara come la pubblica la FCI (informazioni, organizzatore, iscrizioni, programma e orari): il testo da
    "ID Gara" fino alle classifiche. Il sito la mostra in "Info Gara" (nuovo/gara-pagina.js, schedaFci)."""
    a = txt.find('ID Gara:')
    if a < 0 or 'INFORMAZIONI GENERALI' not in txt[a:]:
        return ''
    fine = [i for i in (txt.find('\nCLASSIFICHE\n', a), txt.find('AGGIUNGI QUESTA GARA', a)) if i > 0]
    return txt[a:min(fine) if fine else len(txt)].strip()[:20000]


# ── Arrivi da SegreteriaGare ───
CODICE_TEMPORANEO = re.compile(r'[A-Z]{2}\d{5}')    # stranieri senza tessera italiana: il codice cambia a ogni gara


def ha_posti_vuoti(righe):
    """C'e' una categoria in cui la FCI salta una posizione? (piu' gruppi della stessa categoria = una generale divisa)"""
    posti = collections.defaultdict(set)
    for r in righe:
        if str(r['pos']).isdigit() and not r.get('staffetta'):
            posti[r['cat']].add(int(r['pos']))
    return any(len(p) < max(p) for p in posti.values())


def posti_vuoti(righe_fci, righe_pdf):
    """Una categoria di una gara: le righe del PDF da tenere accanto a quelle FCI. Solo se i due arrivi sono lo stesso (un solo
    gruppo, almeno meta' dei corridori FCI nel PDF, quasi tutti nello stesso posto). Dopo l'ultimo della FCI solo chi non ha
    una tessera italiana. Le righe scelte hanno "posto_vuoto": nei giri dopo sono le sole salvate e il confronto non si puo' rifare."""
    if len({r['gruppo'] for r in righe_fci}) != 1 or len({r['pos'] for r in righe_pdf}) != len(righe_pdf):
        return []
    chiavi = lambda r: {r['cod_fci'], r['atleta_id']} - {''}
    pdf = {k: r for r in righe_pdf for k in chiavi(r)}
    comuni = [(r, next((pdf[k] for k in chiavi(r) if k in pdf), None)) for r in righe_fci]
    comuni = [(a, b) for a, b in comuni if b]
    uguali = sum(str(a['pos']) == str(b['pos']) for a, b in comuni)
    if not all(r.get('posto_vuoto') for r in righe_pdf) and (
            not comuni or len(comuni) * 2 < len(righe_fci) or uguali < 0.9 * len(comuni)):
        return []
    presenti = {k for r in righe_fci for k in chiavi(r)}
    occupati = {int(r['pos']) for r in righe_fci if str(r['pos']).isdigit()}
    ultimo = max(occupati, default=0)
    return [{**r, 'gruppo': righe_fci[0]['gruppo'], 'posto_vuoto': True} for r in righe_pdf
            if int(r['pos']) not in occupati and not chiavi(r) & presenti and (int(r['pos']) < ultimo or r['cod_fci'].startswith('SG_'))]


def aggiungi_segreteriagare(results, calendario, prev_results, dal, al):
    """Aggiunge le categorie che la FCI non ha (ancora) e chi manca nelle altre. Gare di dal..al: si rilegge il PDF; altrimenti
    valgono le righe gia' salvate, tranne una sola lettura ("sg_letto") se la FCI ha lasciato posti vuoti."""
    fci_cat = collections.defaultdict(list)
    for r in results:
        fci_cat[(r['gara'], r['cat'])].append(r)
    fci_gara = collections.defaultdict(list)
    for r in results:
        fci_gara[r['gara']].append(r)
    fci_chi = {(r['gara'], x) for r in results for x in (r['cod_fci'], r['atleta_id'])}
    trovati = {}
    per_giorno = collections.defaultdict(list)
    for g in calendario:
        vecchie = [r for r in prev_results.get(g['fci_id'], []) if r.get('fonte') == 'segreteriagare']
        if vecchie:
            trovati[g['fci_id']] = vecchie
        if g['data'] <= al and 'relay' not in (g.get('tipo_gara') or '').lower():
            per_giorno[g['data']].append(g)
    # da leggere: gare senza classifica, o con posti che ne' la FCI ne' le righe gia' salvate riempiono
    def da_leggere(g):
        if g['data'] < dal and (g.get('sg_letto') or not g.get('n_righe')):
            return False
        return not g.get('n_righe') or ha_posti_vuoti(fci_gara[g['fci_id']] + trovati.get(g['fci_id'], []))
    noti = {}                                       # stesso codice = stesso nome e stessa scheda delle gare FCI
    for r in [x for l in prev_results.values() for x in l] + results:
        if r['cod_fci'] and not r.get('fonte'):
            noti[r['cod_fci']] = r
    per_nome = collections.defaultdict(set)
    for r in noti.values():
        per_nome[r['atleta_id']].add(r['cod_fci'])
    for data, gare in sorted(per_giorno.items()):
        if not any(da_leggere(g) for g in gare):
            continue
        try:
            import cx_segreteriagare as sg
            letti = sg.arrivi(S, gare, mappa_categoria, norm_txt, live=data >= dal)
        except Exception as e:                      # SegreteriaGare non risponde: restano le righe del giro prima
            print(f'segreteriagare {data}: non letto ({e})', flush=True)
            continue
        if data < dal:
            for g in gare:
                g['sg_letto'] = True
        for rid, righe in letti.items():
            if not righe:
                continue
            trovati[rid] = []
            for x in righe:
                aid = atleta_id(x['nome'])
                stesso = per_nome.get(aid, set())
                cod = '' if CODICE_TEMPORANEO.fullmatch(x['cod_fci']) else x['cod_fci']
                cod = cod or (next(iter(stesso)) if len(stesso) == 1 else f'SG_{aid}')
                noto = noti.get(cod)
                trovati[rid].append({'gara': rid, 'data': data, 'cat': x['cat'], 'gruppo': x['gruppo'], 'pos': x['pos'], 'cod_fci': cod,
                                     'atleta_id': noto['atleta_id'] if noto else aid, 'nome': noto['nome'] if noto else x['nome'],
                                     'club': x['club'], 'cat_fci': '', 'fonte': 'segreteriagare', **({'arrivo': x['arrivo']} if x.get('arrivo') else {})})
    # ordine d'arrivo unico di 1° e 2° anno: la FCI non lo pubblica, quindi resta quello di SegreteriaGare anche sulle sue righe
    ordine = {}
    for r in [x for l in prev_results.values() for x in l] + [x for l in trovati.values() for x in l]:
        if r.get('arrivo'):
            ordine[(r['gara'], r['cat'], r['cod_fci'])] = ordine[(r['gara'], r['cat'], r['atleta_id'])] = r['arrivo']
    for r in results:
        a = ordine.get((r['gara'], r['cat'], r['cod_fci'])) or ordine.get((r['gara'], r['cat'], r['atleta_id']))
        if a:
            r['arrivo'] = a
    n = 0
    for rid, righe in trovati.items():
        per_cat = collections.defaultdict(list)
        for r in righe:
            per_cat[r['cat']].append(r)
        righe = [r for cat, l in per_cat.items() for r in (posti_vuoti(fci_cat[(rid, cat)], l) if (rid, cat) in fci_cat else l)]
        for r in righe:
            if (rid, r['cod_fci']) in fci_chi or (rid, r['atleta_id']) in fci_chi:
                continue
            results.append(r)
            n += 1
    if n:
        print(f'piazzamenti da segreteriagare: {n}', flush=True)


def applica_ordini(results, ordini):
    """cx_ordini.json: ordine d'arrivo unico degli Allievi nelle gare gia' passate, ricavato e controllato dai PDF e dal Live timing
    di SegreteriaGare: {gara: {categoria: [codici FCI in ordine d'arrivo]}}. -> righe cambiate"""
    n = 0
    for r in results:
        l = ordini.get(r['gara'], {}).get(r['cat'], [])
        if r['cod_fci'] in l and not r.get('arrivo'):
            r['arrivo'] = l.index(r['cod_fci']) + 1
            n += 1
    return n


def leggi_partenti(prev, calendario, results, dal, al):
    """Partenti dal Live timing di SegreteriaGare (partenti.json): il sito li mostra se il loro PDF dei partenti non c'e'.
    Si leggono per le gare di dal..al che non li hanno ancora; quelli gia' salvati restano."""
    out, fatte = list(prev), {r['gara'] for r in prev}
    noti = {r['cod_fci']: r for r in results if not r.get('fonte')}
    per_giorno = collections.defaultdict(list)
    for g in calendario:
        if dal <= g['data'] <= al and 'relay' not in (g.get('tipo_gara') or '').lower():
            per_giorno[g['data']].append(g)
    for data, gare in sorted(per_giorno.items()):
        if all(g['fci_id'] in fatte for g in gare):
            continue
        try:
            import cx_segreteriagare as sg
            letti = sg.partenti_live(S, gare, mappa_categoria, norm_txt)
        except Exception as e:                      # si riprova al giro dopo
            print(f'segreteriagare partenti {data}: non letti ({e})', flush=True)
            continue
        for rid, righe in letti.items():
            if rid in fatte:
                continue
            for x in righe:
                noto = noti.get(x['cod_fci']) if x['cod_fci'] else None
                out.append({'gara': rid, 'data': data, 'cat': x['cat'], 'gruppo': x['gruppo'], 'bib': x['bib'],
                            'atleta_id': noto['atleta_id'] if noto else atleta_id(x['nome']), 'nome': noto['nome'] if noto else x['nome'], 'club': x['club']})
            print(f'segreteriagare partenti {data}: {len(righe)} -> gara {rid}', flush=True)
    return out


def aggiungi_integrazioni(results, integrazioni, calendario=()):
    """Corridori mancanti trovati in altre classifiche ufficiali: entrano solo in un posto ancora vuoto.
    "gruppo" serve quando nella categoria i due anni hanno classifiche separate; "invece_di" corregge un posto sbagliato, "al_posto_di" un nome sbagliato.
    "intera": tutta la classifica viene da li' perche' la FCI non l'ha pubblicata (CX San Fior 27/12/2026): quando arriva la FCI valgono le sue righe."""
    date = {g['fci_id']: g['data'] for g in calendario}
    for x in integrazioni:
        cat = [r for r in results if r['gara'] == x['gara'] and r['cat'] == x['cat'] and x.get('gruppo') in (None, r['gruppo'])]
        aid = atleta_id(x['nome'])
        if x.get('al_posto_di'):   # la FCI ha scritto un corridore al posto di un altro: la riga cambia nome solo se il primo e' anche in un'altra categoria della gara
            sbagliato = atleta_id(x['al_posto_di'])
            altre = [r for r in results if r['gara'] == x['gara'] and r['atleta_id'] == sbagliato and r['cat'] != x['cat']]
            riga = next((r for r in cat if r['atleta_id'] == sbagliato), None)
            if riga and altre and not any(r['atleta_id'] == aid for r in cat):
                codici = {r['cod_fci'] for r in results if r['atleta_id'] == aid}
                riga.update(pos=x['pos'], cod_fci=codici.pop() if len(codici) == 1 else f'SG_{aid}', atleta_id=aid, nome=x['nome'], club=x['club'], cat_fci='', fonte=x['fonte'])
                for r in [riga, *altre]:
                    r.pop('doppio', None)
            if riga:
                continue
            # nome sbagliato gia' tolto in un giro precedente (le righe con "fonte" non si riusano): il corridore giusto si rimette qui sotto
        if x.get('invece_di') and not any(str(r['pos']) == x['pos'] and r['atleta_id'] != aid for r in cat):
            for r in cat:
                if r['atleta_id'] == aid and str(r['pos']) in (x['invece_di'], x['pos']):
                    r['pos'] = x['pos']
                    r['fonte'] = x['fonte']   # la pagina gara cita chi ha dato il posto giusto
        if not (cat or (x.get('intera') and x['gara'] in date)) or any(str(r['pos']) == x['pos'] or r['atleta_id'] == aid for r in cat):
            continue
        codici = {r['cod_fci'] for r in results if r['atleta_id'] == aid}
        results.append({'gara': x['gara'], 'data': cat[0]['data'] if cat else date[x['gara']], 'cat': x['cat'], 'gruppo': cat[0]['gruppo'] if cat else x['cat'], 'pos': x['pos'],
                        'cod_fci': codici.pop() if len(codici) == 1 else f'SG_{aid}', 'atleta_id': aid, 'nome': x['nome'],
                        'club': x['club'], 'cat_fci': '', 'fonte': x['fonte'], **({'tempo': x['tempo']} if x.get('tempo') else {})})


def disciplina_da_tipo(tipo):
    t = (tipo or '').lower()
    if 'gravel' in t:
        return 'gravel'
    if 'ciclocross' in t or 'relay' in t:
        return 'ciclocross'
    return 'altro'


# ── Main ─────────────────────────────────────────────────────────────────────
def main():
    args = sys.argv[1:]
    opt = lambda k, d=None: next((a.split('=', 1)[1] for a in args if a.startswith(f'--{k}=')), d)
    oggi = datetime.date.today().isoformat()
    start = int(opt('season', season_start(oggi)))
    skey = season_key(start)
    outroot = Path(opt('out', ROOT / 'data' / 'ciclocross'))
    outdir = outroot / skey
    outdir.mkdir(parents=True, exist_ok=True)
    refresh_days = int(opt('refresh-days', 7))

    # cache delle gare gia' scaricate
    prev_results = {}
    f_res = outdir / 'results.json'
    if f_res.exists():
        for r in json.load(open(f_res, encoding='utf-8')):
            prev_results.setdefault(r['gara'], []).append(r)
    prev_cal = {}
    f_cal = outdir / 'calendar.json'
    if f_cal.exists():
        prev_cal = {r['fci_id']: r for r in json.load(open(f_cal, encoding='utf-8'))}
    # schede delle gare (Info Gara): si rileggono per le gare dei prossimi 3 giorni (programma e orari cambiano fino all'ultimo)
    f_det = outdir / 'dettagli.json'
    prev_det = json.load(open(f_det, encoding='utf-8')) if f_det.exists() else {}
    dettagli, da_recuperare = {}, 30   # gare gia' salvate senza scheda: al massimo 30 a giro
    fra3 = (datetime.date.today() + datetime.timedelta(days=3)).isoformat()

    # 1. calendario: luglio N .. giugno N+1
    mesi = [(start, m) for m in range(7, 13)] + [(start + 1, m) for m in range(1, 7)]
    gare = {}
    for n_mese, (anno, mese) in enumerate(mesi, 1):
        avanza('1 di 2 · lettura calendario', n_mese, len(mesi))
        c = calendario_mese(anno, mese)
        print(f'calendario {anno}-{mese:02d}: {len(c)} gare', flush=True)
        gare.update(c)
    if not gare:
        raise SystemExit('Nessuna gara letta dal calendario: markup cambiato? Nulla scritto.')

    # 2. dettagli
    limite = (datetime.date.today() - datetime.timedelta(days=refresh_days)).isoformat()
    results, review_gruppi_fuori, review_gruppi_incerti = [], collections.Counter(), collections.Counter()
    staffette = []
    non_rec = collections.Counter()
    calendario = []
    scaricate = 0

    def staffetta_salvata(rid):   # la gara non si rilegge: resta anche la sua staffetta, se era separata
        if rid + 'R' in prev_cal:
            calendario.append(prev_cal[rid + 'R'])
            results.extend(prev_results.get(rid + 'R', []))
            if rid + 'R' in prev_det:
                dettagli[rid + 'R'] = prev_det[rid + 'R']

    for n_gara, (rid, g) in enumerate(sorted(gare.items(), key=lambda kv: (kv[1]['data'], kv[0])), 1):
        avanza('2 di 2 · risultati gara per gara', n_gara, len(gare))
        old = prev_cal.get(rid)
        passata = g['data'] <= oggi
        riusa = bool(old) and rid in prev_results and g['data'] < limite and old.get('n_righe', 0) > 0
        if riusa and 'relay' in (old.get('tipo_gara') or '').lower() and not any(r.get('staffetta') for r in prev_results[rid]):
            riusa = False  # staffetta salvata nel vecchio formato
        if riusa:
            g.update({k: old[k] for k in ('tipo_gara', 'disciplina', 'geo', 'categorie_ammesse', 'n_righe', 'sg_letto') if k in old})
            results.extend(r for r in prev_results[rid] if not r.get('fonte'))
            calendario.append(g)
            staffetta_salvata(rid)
            if rid in prev_det:
                dettagli[rid] = prev_det[rid]
            elif da_recuperare > 0:
                da_recuperare -= 1
                d = dettaglio(rid)
                time.sleep(0.4)
                if d and d['scheda']:
                    dettagli[rid] = d['scheda']
            continue
        d = dettaglio(rid) if (passata or not old or rid not in prev_det or g['data'] <= fra3) else None
        time.sleep(0.4)
        if d and d.get('scheda'):
            dettagli[rid] = d['scheda']
        elif rid in prev_det:
            dettagli[rid] = prev_det[rid]
        if passata and not d and old and rid in prev_results:   # la FCI non ha risposto: restano i risultati gia' salvati
            g.update({k: old[k] for k in ('tipo_gara', 'disciplina', 'geo', 'categorie_ammesse', 'n_righe', 'sg_letto') if k in old})
            results.extend(r for r in prev_results[rid] if not r.get('fonte'))
            calendario.append(g)
            staffetta_salvata(rid)
            continue
        if d:
            scaricate += 1
            tipo = d['info'].get('Tipo di Gara')
            g.update({'tipo_gara': tipo, 'disciplina': disciplina_da_tipo(tipo), 'geo': d['info'].get('Categoria Geografica'),
                      'categorie_ammesse': d['info'].get('Categorie Ammesse')})
        else:
            g.update({k: old[k] for k in ('tipo_gara', 'disciplina', 'geo', 'categorie_ammesse') if old and k in old})
            g.setdefault('disciplina', 'altro')
        n = 0
        if g.get('disciplina') != 'ciclocross':
            continue  # gravel e altro: hanno la loro stagione (anno solare) e il loro importer
        if d and 'relay' in (g.get('tipo_gara') or '').lower():
            righe = righe_staffetta(rid, g['data'], d['classifiche'])
            staffette.extend(righe)
            g['n_righe'] = len(righe)
            calendario.append(g)
            continue
        individuali, rel, classifiche_rel = separa_staffetta(g, d['classifiche']) if d else ([], None, [])
        if rel:
            righe = righe_staffetta(rel['fci_id'], g['data'], classifiche_rel)
            staffette.extend(righe)
            calendario.append({**rel, 'n_righe': len(righe)})
            if rid in dettagli:
                dettagli[rel['fci_id']] = dettagli[rid]
            if rel['fci_id'] == rid:
                continue
        if d and g.get('disciplina') == 'ciclocross':
            visti = set()
            for c in individuali:
                for x in c['righe']:
                    cat, nota = mappa_categoria(c['gruppo'], x['cat_fci'])
                    if cat is None:
                        (non_rec if nota == 'non_riconosciuto' else review_gruppi_fuori)[c['gruppo']] += 1
                        continue
                    if nota == 'anno_incerto':
                        review_gruppi_incerti[c['gruppo']] += 1
                    riga = {'gara': rid, 'data': g['data'], 'cat': cat, 'gruppo': c['gruppo'], 'pos': x['pos'],
                            'cod_fci': x['cod_fci'], 'atleta_id': atleta_id(x['nome']), 'nome': x['nome'],
                            'club': x['club'], 'cat_fci': x['cat_fci']}
                    k = x['cod_fci']
                    if k in visti:
                        riga['doppio'] = True
                    visti.add(k)
                    results.append(riga)
                    n += 1
        g['n_righe'] = n
        calendario.append(g)
        if scaricate % 20 == 0 and scaricate:
            print(f'  dettagli scaricati: {scaricate}', flush=True)

    aggiungi_segreteriagare(results, calendario, prev_results, limite, oggi)
    aggiungi_integrazioni(results, json.load(open(Path(__file__).with_name('cx_integrazioni.json'), encoding='utf-8')), calendario)
    ordini = json.load(open(Path(__file__).with_name('cx_ordini.json'), encoding='utf-8'))
    applica_ordini(results, ordini)
    passate_toccate = False
    for f in outroot.glob('*/results.json'):        # stagioni passate: si riscrivono una volta sola, quando manca qualche ordine
        if f.parent.name != skey:
            passate = json.load(open(f, encoding='utf-8'))
            if applica_ordini(passate, ordini):
                json.dump(passate, open(f, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
                passate_toccate = True
                print(f'{f.parent.name}: ordini degli Allievi aggiornati', flush=True)
    for stagione, blocco in json.load(open(Path(__file__).with_name('cx_staffette_passate.json'), encoding='utf-8')).items():
        d_st = outroot / stagione
        if stagione == skey or not (d_st / 'results.json').exists():
            continue
        tre = [json.load(open(d_st / f'{n}.json', encoding='utf-8')) for n in ('calendar', 'results', 'athletes')]
        if aggiungi_staffette_passate(*tre, blocco):
            for n, dati in zip(('calendar', 'results', 'athletes'), tre):
                json.dump(dati, open(d_st / f'{n}.json', 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
            passate_toccate = True
            print(f'{stagione}: staffette aggiunte', flush=True)
    dividi_esordienti_insieme(results)
    correggi_anni_esordienti(results)
    results.extend(categorie_staffetta(staffette, results))
    regioni = json.load(open(Path(__file__).with_name('cx_staffette_regionali.json'), encoding='utf-8'))
    integra_staffette_regionali(calendario, results, regioni.get(skey, []))

    # schede doppie gia' unite (data/atleti_alias.json: vecchio id -> id vero)
    try:
        alias = json.load(open(ROOT / 'data' / 'atleti_alias.json', encoding='utf-8'))
    except Exception:
        alias = {}
    for r in results:
        r['atleta_id'] = alias.get(r['atleta_id'], r['atleta_id'])

    f_part = outdir / 'partenti.json'
    prev_part = json.load(open(f_part, encoding='utf-8')) if f_part.exists() else []
    partenti = leggi_partenti(prev_part, calendario, results, (datetime.date.today() - datetime.timedelta(days=3)).isoformat(), oggi)
    for r in partenti:
        r['atleta_id'] = alias.get(r['atleta_id'], r['atleta_id'])
    if partenti:
        json.dump(partenti, open(f_part, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))

    # 3. atleti per codice FCI + omonimi
    atleti, per_nome = {}, collections.defaultdict(set)
    for r in sorted(results, key=lambda r: r['data']):
        a = atleti.setdefault(r['cod_fci'], {'atleta_id': r['atleta_id'], 'nome': r['nome'], 'n_gare': 0})
        a.update({'genere': r['cat'][-1], 'categoria': r['cat'], 'club': r['club']})
        a['n_gare'] += 1
        per_nome[r['atleta_id']].add(r['cod_fci'])
    omonimi = {k: sorted(v) for k, v in per_nome.items() if len(v) > 1}
    doppi = sum(1 for r in results if r.get('doppio'))

    review = {'gruppi_fuori_classifica': dict(review_gruppi_fuori.most_common()),
              'gruppi_non_riconosciuti': dict(non_rec.most_common()),
              'gruppi_anno_incerto': dict(review_gruppi_incerti.most_common()),
              'omonimi_stesso_nome_codici_diversi': omonimi, 'righe_doppie_nella_stessa_gara': doppi}

    def dump(name, obj):
        json.dump(obj, open(outdir / name, 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))
    dump('calendar.json', calendario)
    dump('results.json', results)
    dump('athletes.json', atleti)
    ids = {g['fci_id'] for g in calendario}
    dump('dettagli.json', {k: v for k, v in sorted(dettagli.items()) if k in ids})
    json.dump(review, open(outdir / 'review.json', 'w', encoding='utf-8'), ensure_ascii=False, indent=1)
    idx = outroot / 'index.json'
    seasons = sorted({p.name for p in outroot.iterdir() if p.is_dir()})
    adesso = datetime.datetime.now().isoformat(timespec='seconds')
    try:
        passate = json.load(open(idx, encoding='utf-8')).get('passate')
    except Exception:
        passate = None
    if passate_toccate:   # avvisa la copia su Render (server/cx-dati.js) di riscaricare anche le stagioni passate
        passate = adesso
    json.dump({'current': skey, 'seasons': seasons, 'updated': adesso, **({'passate': passate} if passate else {})},
              open(idx, 'w', encoding='utf-8'), indent=1)
    print(f'FINITO {skey}: {len(calendario)} gare, {len(results)} piazzamenti, {len(atleti)} atleti, '
          f'{len(omonimi)} omonimi, {doppi} righe doppie, {sum(review_gruppi_fuori.values())} righe fuori categoria, '
          f'{sum(non_rec.values())} non riconosciute -> {outdir}')


if __name__ == '__main__':
    main()
