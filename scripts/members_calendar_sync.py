#!/usr/bin/env python
"""
Controllo settimanale del calendario STRADA contro members.federciclismo.it (pubblico, senza login).

Trova le gare ancora da correre o appena passate che la FCI ha annullato, rinviato o cancellato, e le scrive in
scraper/gare_sparite.json: fci_complete_scraper.py le toglie dal calendario al giro successivo e non le riaggiunge.
  - non tocca mai una gara che ha gia' risultati
  - se la FCI rimette in calendario una gara tolta, la toglie dall'elenco
  - le gare NUOVE non le aggiunge: le porta gia' ogni giorno fci_complete_scraper.py (qui si segnalano soltanto)

Gira il giovedi da Task Scheduler (run-members-calendar.ps1) dentro ics.py, che pubblica l'elenco: qui niente git.

  python scripts/members_calendar_sync.py            anteprima (non scrive nulla)
  python scripts/members_calendar_sync.py --apply    scrive scraper/gare_sparite.json

Se la scansione non e' credibile (poche gare, o troppe delle nostre non ritrovate) si ferma con errore senza scrivere:
meglio una gara in piu' che una gara persa per un errore di lettura.
"""
import sys, re, json, html, time, datetime, subprocess, unicodedata
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / 'data'
ELENCO = ROOT / 'scraper' / 'gare_sparite.json'
sys.path.insert(0, str(ROOT / 'scraper'))
from calendar_scraper import slug, parse_date  # noqa: E402

APPLY = '--apply' in sys.argv
BASE = 'https://members.federciclismo.it'
STATE_RE = re.compile(r'ANNULLAT|RINVIAT|SOSPES|SLITTAT|NON\s+SI\s+DISPUTA|ANNULLATA', re.I)
UA = {'User-Agent': 'Mozilla/5.0'}


def get(url, tries=3):
    # curl invece di requests: il certificato di Members non ha l'intermedio e Python lo rifiuta (curl/Node no)
    for i in range(tries):
        try:
            r = subprocess.run(['curl', '-s', '-L', '-m', '40', '-A', 'Mozilla/5.0', url], capture_output=True)
            if r.returncode == 0 and r.stdout:
                return r.stdout.decode('utf-8', 'replace')
        except Exception:
            pass
        time.sleep(1.5 * (i + 1))
    return ''


def norm(s):
    s = unicodedata.normalize('NFD', str(s or '').upper())
    s = ''.join(c for c in s if unicodedata.category(c) != 'Mn')
    s = re.sub(r'[^A-Z0-9]+', ' ', s).strip()
    return re.sub(r'^\d+\s*', '', s)


STAGE_RE = re.compile(r'(PROLOGO|CLASSIFICA GENERALE|(PRIMA|SECONDA|TERZA|QUARTA|QUINTA|SESTA|SETTIMA|OTTAVA|NONA|DECIMA|[0-9]+)[ ]+(SEMI)?TAPPA)')


def core(s):
    # nome senza edizione e senza parole di tappa: "74 COPPA DEL MOBILIO PRIMA TAPPA" == "74 COPPA DEL MOBILIO"
    return re.sub(r'\s+', ' ', STAGE_RE.sub(' ', norm(s))).strip()


GENERIC = {'GRAN','PREMIO','TROFEO','COPPA','MEMORIAL','GP','CITTA','DI','DEL','DELLA','DEI','DEGLI','DELLE','E','A','AL','IL','LA','LO','PROVA','CHALLENGE','MEM','TR','CAV','UFF','COMUNE','CICLISTICA'}


def toks(s):
    return {w for w in core(s).split() if len(w) > 2 and w not in GENERIC and not w.isdigit()}


def same_race(c, m):
    # stessa data e: nome uguale, oppure almeno 2 parole distintive in comune, oppure stesso luogo e una parola in comune
    if c['data'] != m['data']:
        return False
    if core(c['nome']) == core(m['nome']):
        return True
    a, b = toks(c['nome']), toks(m['nome'])
    common = a & b
    lc, lm = norm(c.get('luogo')), norm(m.get('luogo'))
    luogo_ok = bool(lc) and bool(lm) and (lc in lm or lm in lc)
    if lc and lm and not luogo_ok:
        return False                      # nomi di serie condivisi (es. "Giro di Puglia Challenge"): servono luoghi uguali
    if len(common) >= 2:
        return True
    return bool(common) and luogo_ok


def moved_to(c, items):
    # la stessa gara con un'altra data: stesso nome, oppure stesso luogo e almeno una parola distintiva in comune
    for x in items:
        if x['data'] == c['data']:
            continue
        if core(x['nome']) == core(c['nome']):
            return x
        lc, lm = norm(c.get('luogo')), norm(x.get('luogo'))
        if lc and lm and (lc in lm or lm in lc) and (toks(c['nome']) & toks(x['nome'])):
            return x
    return None


def days(a, b):
    try:
        return abs((datetime.date.fromisoformat(a) - datetime.date.fromisoformat(b)).days)
    except Exception:
        return 999


def clean(s):
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', s or ''))).strip()


def scan_members(frm, to):
    """Gare del settore Strada (sectorId=1) tra due date (datetime.date)."""
    items = {}
    f, t = frm.strftime('%d%%2F%m%%2F%Y'), to.strftime('%d%%2F%m%%2F%Y')
    for page in range(1, 200):
        txt = get(f'{BASE}/race?sectorId=1&StartDt={f}&EndDt={t}&page={page}')
        ms = list(re.finditer(r'<li>\s*<a href="/race/detail/(\d+)/">([\s\S]*?)</a>\s*<div class="btnGare', txt))
        if not ms:
            break
        new = 0
        for m in ms:
            rid, inner = m.group(1), m.group(2)
            if rid in items:
                continue
            new += 1
            data = clean((re.search(r'<span class="calData">([^<]*)</span>', inner) or [None, ''])[1])
            h3 = clean((re.search(r'<h3>([\s\S]*?)</h3>', inner) or [None, ''])[1])
            h4 = clean((re.search(r'<h4>([\s\S]*?)</h4>', inner) or [None, ''])[1])
            spans = [clean(x) for x in re.findall(r'<span>([\s\S]*?)</span>', inner)]
            nome = re.sub(r'^[^-]+-\s*', '', h3).strip()
            cl = re.search(r'Classe:\s*(?:\([^)]+\))?\s*(.*)$', h4)
            items[rid] = {
                'id': rid, 'data': parse_date(data), 'nome': nome,
                'categoria': (cl.group(1).strip() if cl else ''),
                'luogo': spans[0] if spans else '', 'livello': (spans[1] if len(spans) > 1 else '').split('-')[0].strip(),
            }
        if not new:
            break
        time.sleep(0.3)
    return items


def confronta(cal, res, mem, tolte, oggi):
    """(nuovo elenco delle gare tolte, rapporto). Solleva RuntimeError se la scansione non e' credibile."""
    iso_from, iso_to = (d.isoformat() for d in finestra(oggi))
    window = [c for c in cal if iso_from <= (c.get('data') or '') <= iso_to and c['id'] not in tolte]
    with_fci = [c for c in window if c.get('fci_id')]
    seen_fci = sum(1 for c in with_fci if str(c['fci_id']) in mem)
    print(f'  righe del calendario nella finestra: {len(window)}, con ID FCI {len(with_fci)}, ritrovate su Members {seen_fci}')
    if len(mem) < 50 or (with_fci and seen_fci / len(with_fci) < 0.8):
        raise RuntimeError('scansione NON credibile: elenco non toccato')

    res_names = {}
    for r in res:
        res_names.setdefault(r.get('data', ''), set()).add(norm(r.get('nome_gara') or ''))

    def has_results(c):
        n = core(c['nome'])
        return any(n and core(rn) and (n in core(rn) or core(rn) in n or n[:20] == core(rn)[:20]) for rn in res_names.get(c['data'], ()))

    by_core = {}
    for m in mem.values():
        by_core.setdefault(core(m['nome']), []).append(m)
    nuove, report = {}, {'tolte': [], 'da_controllare': [], 'rimesse': [], 'nuove_da_fci': []}
    for c in window:
        m = mem.get(str(c.get('fci_id') or '')) or next((x for x in mem.values() if same_race(c, x)), None)
        stato = (m and STATE_RE.search(m['nome'])) or STATE_RE.search(c['nome'])
        if stato:
            motivo = f"Members: {m['nome'] if m else c['nome']}"
        elif m:
            continue
        elif any(days(x['data'], c['data']) <= 10 for x in by_core.get(core(c['nome']), [])):
            continue                                            # gara a tappe (Members ha una riga sola) o data di poco diversa
        elif (c.get('tipo') or '') == 'internazionale' and not c.get('fci_id'):
            report['da_controllare'].append({'id': c['id'], 'motivo': 'internazionale senza ID FCI, non su Members'})
            continue
        else:
            mv = moved_to(c, mem.values())
            motivo = f"sparita: spostata su Members al {mv['data']}" if mv else 'sparita da Members (cancellata dalla FCI)'
        if has_results(c):
            report['da_controllare'].append({'id': c['id'], 'motivo': motivo + ' ma ha risultati'})
        else:
            nuove[c['id']] = motivo
            if stato and m:      # il sito la riprenderebbe dalla FCI col nome nuovo ("RINVIATA ...")
                nuove[f"{slug(m['nome'])}_{m['data']}"] = motivo
            report['tolte'].append({'id': c['id'], 'motivo': motivo})
    if len(report['tolte']) > max(25, 0.15 * len(window)):
        raise RuntimeError(f"{len(report['tolte'])} gare da togliere su {len(window)}: troppe, probabile errore di lettura, elenco non toccato")

    # gare tolte che la FCI ha rimesso in calendario con lo stesso nome e la stessa data
    valide = {f"{slug(m['nome'])}_{m['data']}" for m in mem.values() if m['data'] and not STATE_RE.search(m['nome'])}
    report['rimesse'] = [{'id': i} for i in tolte if i in valide]
    noti = {str(c.get('fci_id')) for c in cal}
    report['nuove_da_fci'] = [{'id': f"{slug(m['nome'])}_{m['data']}"} for m in mem.values() if m['id'] not in noti and not STATE_RE.search(m['nome'])]
    return {**{i: v for i, v in tolte.items() if i not in valide}, **nuove}, report


def finestra(oggi):
    """Da due settimane fa a fine anno; da novembre anche l'anno dopo, come il calendario del sito."""
    return oggi - datetime.timedelta(days=14), datetime.date(oggi.year + (oggi.month >= 11), 12, 31)


def leggi(path):
    return json.loads(path.read_text(encoding='utf-8'))


def main():
    oggi = datetime.date.today()
    frm, to = finestra(oggi)
    elenco = leggi(ELENCO)
    print(f'Scansione Members (Strada) {frm} -> {to} ...')
    mem = scan_members(frm, to)
    print(f'  gare su Members: {len(mem)}')
    try:
        ids, report = confronta(leggi(DATA / 'calendar.json'), leggi(DATA / 'results_raw.json'), mem, elenco['ids'], oggi)
    except RuntimeError as e:
        sys.exit(f'ERRORE: {e}')
    print('RISULTATO: ' + ' | '.join(f'{k} {len(v)}' for k, v in report.items()))
    for k, v in report.items():
        for x in v[:40]:
            print(f'  [{k}] {x}')
    if not APPLY:
        print('Anteprima: nulla scritto. Aggiungi --apply.')
    elif ids == elenco['ids']:
        print('Nessuna modifica.')
    else:
        ELENCO.write_text(json.dumps({**elenco, 'ids': ids}, indent=1, ensure_ascii=False) + '\n', encoding='utf-8', newline='\n')
        print('Elenco aggiornato: lo pubblica ics.py.')


if __name__ == '__main__':
    main()
