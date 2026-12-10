"""
Ordini d'arrivo del ciclocross pubblicati da segreteriagare.it (PDF di CrossMgr), nello stesso formato di quelli FCI.

Li usa cx_import.py per le gare che sulla pagina FCI non hanno ancora la classifica: escono poche ore dopo la gara, la FCI
a volte il giorno dopo. Quando la FCI pubblica una categoria vale la sua, ma nei posti che lascia vuoti restano quelli del
PDF: la FCI non pubblica gli stranieri. Il PDF ha il codice tesserato FCI ("License"), quindi i corridori si riconoscono dal
codice e non dal nome; nei PDF di EvoData (es. Trofeo Citta' di Firenze) il codice manca e vale il nome.
"""
import io, re, datetime

BASE = 'https://www.segreteriagare.it/gare'
NOMI_FILE = ('CXCC', 'ICXCC', 'NCXCC')      # gara unica; internazionale e sua abbinata nazionale nello stesso giorno
RIGA = re.compile(r'(?:(?P<nat>[A-Z]{3}) )?(?P<cat>\D.*?) ?(?P<anno>(?:19|20)\d\d) (?P<sesso>Men|Women)(?: (?P<resto>.*))?$')
CODICE = re.compile(r'(?:[A-Z]\d{6}|\d{6}[A-Z]|[A-Z]{2}\d{5})')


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
            m = next((m for m in (re.match(r'(.+) \((Men|Women)\)$', t) for t in testi[:i]) if m), None)
            if not m:
                continue                    # "(Open)" = arrivo di tutte le categorie insieme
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
                                   'nome': re.sub(r'\s+', ' ', nome.replace(',', ' ')).strip().upper(), 'club': squadra.strip()})
    return titolo, list(gruppi.values())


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
    return [{**r, 'cat': cat, 'gruppo': g['gruppo']} for cat, g in utili
            if cat not in con_open or 'OPEN' in g['gruppo'].upper() for r in g['righe']]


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


def arrivi(sessione, gare_del_giorno, mappa_categoria, norm):
    """gare_del_giorno: tutte le gare del calendario di una data -> {fci_id: righe}."""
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
    return out
