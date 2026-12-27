"""
Ordini d'arrivo del ciclocross pubblicati da segreteriagare.it (PDF di CrossMgr), nello stesso formato di quelli FCI.

Li usa cx_import.py per le gare che sulla pagina FCI non hanno ancora la classifica: escono poche ore dopo la gara, la FCI
a volte il giorno dopo. Quando la FCI pubblica una categoria vale la sua, ma nei posti che lascia vuoti restano quelli del
PDF: la FCI non pubblica gli stranieri. Il PDF ha il codice tesserato FCI ("License"), quindi i corridori si riconoscono dal
codice e non dal nome; nei PDF di EvoData (es. Trofeo Citta' di Firenze) il codice manca e vale il nome.

Finche' il PDF non c'e' si leggono le pagine "Live timing" (CrossMgr) delle partenze gia' concluse: hanno gli stessi dati.
"""
import io, json, re, datetime, statistics

BASE = 'https://www.segreteriagare.it/gare'
BASE_LIVE = 'https://www.segreteriagare.it/results'
NOMI_FILE = ('CXCC', 'ICXCC', 'NCXCC')      # gara unica; internazionale e sua abbinata nazionale nello stesso giorno
RIGA = re.compile(r'(?:(?P<nat>[A-Z]{3}) )?(?P<cat>\D.*?) ?(?P<anno>(?:19|20)\d\d) (?P<sesso>Men|Women)(?: (?P<resto>.*))?$')
CODICE = re.compile(r'(?:[A-Z]\d{6}|\d{6}[A-Z]|[A-Z]{2}\d{5})')


TEMPO = re.compile(r'(?<![\d:+-])\d{1,2}:\d\d(?::\d\d)?(?![\d:])')


def _giri(testo):
    """Riga di un PDF CrossMgr -> secondi di ogni giro; vuoto se la loro somma non torna col tempo totale (colonne mancanti)."""
    v = [sum(int(x) * 60 ** i for i, x in enumerate(reversed(t.split(':')))) for t in TEMPO.findall(testo)]
    for giri in (v[1:], v[2:]):             # dopo il tempo totale puo' esserci il distacco
        if len(giri) > 1 and abs(sum(giri) - v[0]) <= len(giri) + 3:
            return giri
    return []


def pdf_del_giorno(sessione, data):
    """-> [(nome file, contenuto)] dei PDF di arrivo di quella data (AAAA-MM-GG). Se manca: 404 o la loro pagina "Classifiche in arrivo"."""
    out = []
    for n in NOMI_FILE:
        nome = data.replace('-', '') + n + '.pdf'
        r = sessione.get(f'{BASE}/{data[:4]}/{nome}', timeout=25)
        if r.status_code == 200 and r.content[:4] == b'%PDF':
            out.append((nome, r.content))
        elif r.status_code != 404 and 'attesa_classifiche' not in r.url:
            raise RuntimeError(f'{nome}: risposta {r.status_code}')
    return out


def _linee(page):
    linee = []
    for w in sorted(page.extract_words(x_tolerance=1.5), key=lambda w: (w['top'], w['x0'])):
        if linee and w['top'] - linee[-1][0]['top'] <= 3:
            linee[-1].append(w)
        else:
            linee.append([w])
    return [sorted(l, key=lambda w: w['x0']) for l in linee]


RIGA_EVO = re.compile(r'(?P<pos>\d+) \d+ (?P<nome>\D+?) (?:\d+ )?(?P<sesso>[MF]) (?P<cat>[A-Z]+\d?) \d+ (?P<club>.+) [A-Z]{3} (?P<uci>\d{11})(?: |$)')


def _pagina_evodata(testi, gruppi):
    """Pagina di un PDF EvoData: aggiunge le righe a gruppi e dice il titolo (None se il formato e' un altro). Tra le righe puo'
    esserci la seconda parte di una squadra dal nome lungo."""
    i = next((k for k, t in enumerate(testi) if t.startswith('Pos Pett Atleta') and 'UCI ID' in t), None)
    m = next((m for m in (re.search(r'Ordine di Arrivo - ([^,]+)', t) for t in testi[:i or 0]) if m), None)
    if i is None or not m or any(re.match(r'Fascia', t) for t in testi[:i]):
        return None
    ultima = None
    for t in testi[i + 1:]:
        r = RIGA_EVO.match(t)
        if r:
            nome = m.group(1).strip().upper()
            g = gruppi.setdefault(nome, {'gruppo': nome, 'sesso': r.group('sesso'), 'righe': []})
            ultima = {'pos': r.group('pos'), 'cod_fci': '', 'anno': '', 'nome': re.sub(r'\s+', ' ', r.group('nome')).strip().upper(), 'club': r.group('club').strip()}
            g['righe'].append(ultima)
        elif ultima and len(t) <= 25 and t == t.upper() and not re.search(r'\d', t):
            ultima['club'] += ' ' + t
            ultima = None
        else:
            ultima = None
    return testi[0]


def leggi(contenuto):
    """PDF -> (titolo della gara, [{'gruppo','sesso','righe'}]). Solo chi ha una posizione (niente ritirati)."""
    import pdfplumber
    titolo, gruppi = '', {}
    with pdfplumber.open(io.BytesIO(contenuto)) as pdf:
        for page in pdf.pages:
            linee = _linee(page)
            testi = [' '.join(w['text'] for w in l) for l in linee]
            i = next((k for k, t in enumerate(testi) if t.startswith('Pos Bib Name Team')), None)
            if i is None:
                t = _pagina_evodata((page.extract_text() or '').split('\n'), gruppi)
                titolo = titolo or t or ''
                continue
            m = next((m for m in (re.match(r'(.+) \((Men|Women|Open)\)$', t) for t in testi[:i]) if m), None)
            if not m or (m.group(2) == 'Open' and not m.group(1).upper().startswith('ARRIVO')):
                continue                    # "ARRIVO ... (Open)" = arrivo di tutte le categorie insieme: da' solo l'ordine (vedi ordine_unico)
            titolo = titolo or testi[0]
            x_squadra = next(w['x0'] for w in linee[i] if w['text'] == 'Team') - 1
            x_naz = next(w['x0'] for w in linee[i] if w['text'].startswith('Nat')) - 1
            g = gruppi.setdefault(m.group(1), {'gruppo': m.group(1), 'sesso': m.group(2)[0].replace('W', 'F'), 'righe': []})
            for l in linee[i + 1:]:
                if len(l) < 5 or not (l[0]['text'].isdigit() and l[1]['text'].isdigit()):
                    continue
                parte = lambda a, b: ' '.join(w['text'] for w in l[2:] if a <= w['x0'] < b)
                nome, squadra, resto = parte(0, x_squadra), parte(x_squadra, x_naz), RIGA.match(parte(x_naz, 1e9))
                if ',' not in nome or not resto:
                    continue
                cod = (resto.group('resto') or '').split(' ')[0]
                g['righe'].append({'pos': l[0]['text'], 'cod_fci': cod if CODICE.fullmatch(cod) else '', 'anno': resto.group('anno'),
                                   'nome': re.sub(r'\s+', ' ', nome.replace(',', ' ')).strip().upper(), 'club': squadra.strip(),
                                   'giri': _giri(' '.join(w['text'] for w in l))})
    return titolo, list(gruppi.values())


def tempi_individuali(righe):
    """Righe di una categoria con due gruppi, in ordine di giri e tempo individuale; None se mancano i tempi dei giri.
    I gruppi possono partire a ondate (il 1° anno 15-45 secondi dopo il 2°) ma il cronometro e' uno solo, dalla prima ondata, e il
    ritardo non e' scritto da nessuna parte: si ricava dal primo giro, piu' lento dei successivi solo per chi e' partito dopo,
    arrotondato ai 15 secondi, e si toglie."""
    if any(len(r.get('giri') or []) < 2 for r in righe):
        return None
    primo = {}
    for r in righe:
        primo.setdefault(r['gruppo'], []).append(r['giri'][0] - statistics.median(r['giri'][1:-1] or r['giri'][1:]))
    primo = {g: statistics.median(v) for g, v in primo.items()}
    base = primo[max(primo, key=lambda g: (re.findall(r'\d', g) or ['0'])[-1])]        # parte per primo il 2° anno
    ritardo = {g: max(0, 15 * round((v - base) / 15)) for g, v in primo.items()}
    if any(ritardo.values()):
        print(f'segreteriagare: partenze a ondate, ritardi tolti {ritardo}', flush=True)
    return sorted(righe, key=lambda r: (-len(r['giri']), sum(r['giri']) - ritardo[r['gruppo']], int(r['pos'])))


def ordine_unico(gruppi, righe):
    """Allievi 1° e 2° anno corrono insieme ma hanno due classifiche, tutte e due dal 1° posto: "arrivo" e' il posto nell'ordine
    unico, con cui il sito li mette in fila. Vale il tempo individuale; senza i tempi dei giri, la classifica della partenza
    ("ARRIVO ..."). Solo se tutta la categoria sta nella stessa partenza."""
    chi = lambda r: r['cod_fci'] or r['nome']
    partenze = [{chi(r): int(r['pos']) for r in g['righe']} for g in gruppi if g['gruppo'].upper().startswith('ARRIVO')]
    for cat in {r['cat'] for r in righe}:
        l = [r for r in righe if r['cat'] == cat]
        posti = next((p for p in partenze if all(chi(r) in p for r in l)), None)
        if posti and len({r['gruppo'] for r in l}) > 1:
            for i, r in enumerate(tempi_individuali(l) or sorted(l, key=lambda r: posti[chi(r)]), 1):
                r['arrivo'] = i
    return righe


def righe_per_gara(gruppi, mappa_categoria):
    """Righe delle sole categorie agoniste. Con la classifica OPEN, quelle separate di Elite e Under 23 sono doppioni."""
    utili = []
    for g in gruppi:
        if g['gruppo'].upper().startswith('ARRIVO'):
            continue                        # partenza con piu' categorie insieme (es. "ARRIVO P4 (OPEN M, F1M)")
        cat, _ = mappa_categoria(g['gruppo'], '')
        if cat:
            utili.append((cat.rsplit('_', 1)[0] + '_' + g['sesso'], g))
    con_open = {cat for cat, g in utili if 'OPEN' in g['gruppo'].upper()}
    return ordine_unico(gruppi, [{**r, 'cat': cat, 'gruppo': g['gruppo']} for cat, g in utili
                                 if cat not in con_open or 'OPEN' in g['gruppo'].upper() for r in g['righe']])


def _parole(nome, norm):
    return {p for p in norm(nome).split() if len(p) > 2 and p not in ('GARA', 'TOP', 'CLASS', 'CICLOCROSS', 'TROFEO', 'PROVA', 'NAZIONALE', 'DEL', 'DELLA')}


def scegli_gara(titolo, gare, norm):
    """La gara del calendario FCI con quel titolo; nessuna se non e' chiaro quale sia."""
    t = _parole(titolo, norm)
    voti = sorted(((len(t & p) / max(1, min(len(t), len(p))), len(t & p), g['fci_id']) for g in gare for p in [_parole(g['nome'], norm)]), reverse=True)
    if not voti or voti[0][0] < 0.6 or (voti[0][1] < 2 and voti[0][0] < 1):
        return None
    if len(voti) > 1 and voti[1][:2] == voti[0][:2]:
        return None
    return voti[0][2]


def leggi_live(pagina):
    """Pagina CrossMgr di una partenza -> (localita', gruppi come leggi()). Gruppi vuoti se la gara non e' finita."""
    m = re.search(r'\bpayload\s*=\s*(?=\{)', pagina)
    if not m:
        return '', []
    p = json.JSONDecoder().raw_decode(pagina[m.end():])[0]
    if not p.get('raceIsFinished') or p.get('raceIsRunning') or p.get('isLive'):
        return p.get('raceAddress') or '', []
    gruppi, cat = [], p.get('catDetails') or []
    if not any((c.get('name') or '').upper().startswith('ARRIVO') for c in cat):
        cat = [{**c, 'name': 'ARRIVO (Open)'} if c.get('name') == 'All' else c for c in cat]   # "All": tutta la partenza in ordine di giri e tempo
    for c in cat:
        nome = re.sub(r' \((Men|Women|Open)\)$', '', c.get('name') or '')
        if nome == 'All' or (c.get('gender') not in ('Men', 'Women') and not nome.upper().startswith('ARRIVO')):
            continue                        # "ARRIVO ... (Open)" = arrivo di tutte le categorie insieme: da' solo l'ordine (vedi ordine_unico)
        righe, partiti = [], []
        for pett in c.get('pos') or []:
            d = p['data'].get(str(pett)) or {}
            if d.get('status') in (None, 'NP', 'DNS') or not d.get('LastName'):
                continue                    # iscritto ma non partito
            cod = str(d.get('License') or '').strip()
            chi = {'cod_fci': cod if CODICE.fullmatch(cod) else '', 'anno': str(d.get('Age') or ''),
                   'nome': re.sub(r'\s+', ' ', f"{d['LastName']} {d.get('FirstName') or ''}").strip().upper(), 'club': str(d.get('Team') or '').strip()}
            t = d.get('raceTimes') or []
            chi['giri'] = [b - a for a, b in zip(t, t[1:])]
            partiti.append({**chi, 'bib': int(pett)})
            if d['status'] == 'Finisher':
                righe.append({'pos': str(len(righe) + 1), **chi})
        gruppi.append({'gruppo': nome, 'sesso': 'F' if c['gender'] == 'Women' else 'M', 'righe': righe, 'partiti': partiti})
    return p.get('raceAddress') or '', gruppi


_LIVE = {}                                  # nello stesso giro servono sia agli arrivi sia ai partenti: si scaricano una volta


def live_del_giorno(sessione, data):
    """-> [(localita', gruppi)], una voce per partenza. Nessuna pagina per quella data: lista vuota."""
    if data not in _LIVE:
        _LIVE[data] = _scarica_live(sessione, data)
    return _LIVE[data]


def _scarica_live(sessione, data):
    r = sessione.get(f"{BASE_LIVE}{data.replace('-', '')}/", timeout=25)
    if r.status_code == 404:
        return []
    r.raise_for_status()
    out = []
    for f in sorted(set(re.findall(r'href="(' + re.escape(data) + r'-[\w-]+\.html)"', r.text))):
        x = sessione.get(f"{BASE_LIVE}{data.replace('-', '')}/{f}", timeout=25)
        x.raise_for_status()
        x.encoding = 'utf-8'
        out.append(leggi_live(x.text))
    return out


def _live_per_gara(sessione, gare, norm):
    """gare di una data -> {fci_id: gruppi}. La gara si riconosce dalla localita' del calendario FCI."""
    gruppi = {}
    for luogo, g in live_del_giorno(sessione, gare[0]['data']):
        dove = [x for x in gare if norm(x.get('luogo') or '') and norm(luogo).startswith(norm(x['luogo']))]
        if len(dove) == 1:
            gruppi.setdefault(dove[0]['fci_id'], []).extend(g)
        elif g:
            print(f"segreteriagare live {gare[0]['data']}: gara non riconosciuta ({luogo})", flush=True)
    return gruppi


def partenti_live(sessione, gare, mappa_categoria, norm):
    """gare di una data -> {fci_id: righe con il pettorale} di chi e' partito, ritirati compresi."""
    out = {}
    for rid, g in _live_per_gara(sessione, gare, norm).items():
        righe = righe_per_gara([{**x, 'righe': x['partiti']} for x in g if not x['gruppo'].upper().startswith('ARRIVO')], mappa_categoria)
        if righe:
            out[rid] = righe
    return out


def arrivi_live(sessione, gare, mappa_categoria, norm):
    """gare di una data ancora senza PDF -> {fci_id: righe}."""
    out = {}
    for rid, g in _live_per_gara(sessione, gare, norm).items():
        righe = righe_per_gara(g, mappa_categoria)
        print(f"segreteriagare live {gare[0]['data']}: {len(righe)} piazzamenti -> gara {rid}", flush=True)
        if righe:
            out[rid] = righe
    return out


def arrivi(sessione, gare_del_giorno, mappa_categoria, norm, live=False):
    """gare_del_giorno: tutte le gare del calendario di una data -> {fci_id: righe}. live: senza PDF si prova il Live timing."""
    out = {}
    for nome, contenuto in pdf_del_giorno(sessione, gare_del_giorno[0]['data']):
        titolo, gruppi = leggi(contenuto)
        righe = righe_per_gara(gruppi, mappa_categoria)
        # internazionale e abbinata nazionale hanno lo stesso titolo: le distingue il nome del file
        tipo = {'I': 'Internazionale', 'N': 'Nazionale'}.get(nome[8])
        gare = [g for g in gare_del_giorno if not tipo or g.get('geo') == tipo]
        rid = scegli_gara(titolo, gare, norm) if righe else None
        print(f"segreteriagare {nome}: {titolo or 'formato non previsto'} | {len(righe)} piazzamenti -> gara {rid or 'non riconosciuta'}", flush=True)
        if rid:
            out[rid] = righe
    senza = [g for g in gare_del_giorno if g['fci_id'] not in out]
    if live and senza:
        try:
            out.update(arrivi_live(sessione, senza, mappa_categoria, norm))
        except Exception as e:              # i PDF gia' letti restano validi
            print(f"segreteriagare live {gare_del_giorno[0]['data']}: non letto ({e})", flush=True)
    return out
