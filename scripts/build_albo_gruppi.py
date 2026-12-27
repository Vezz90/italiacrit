"""Collega fra loro le serie dell'albo d'oro che sono la STESSA gara corsa in categorie diverse (scelta del proprietario, 27/12/2026:
stessa gara = un solo albo, senza distinguere categoria e sesso).

Input : data/albo/index.json + shard_XX.json (scripts/build_race_series.py) e data/ciclismo-storico/<anno>/races.json (luoghi)
Output: data/albo/gruppi.json   {"gruppi": [[id serie, ...], ...]}

Il nome uguale da solo non basta ("GRAN PREMIO DELLA LIBERAZIONE" esiste in tutta Italia): serve anche lo stesso luogo, oppure, per i nomi
che identificano la gara, la stessa regione con date a non piu' di 3 giorni nello stesso anno. Il nome lungo che comincia con quello corto
("TROFEO ORO IN EURO" / "TROFEO ORO IN EURO YOUNG EDITION") vale solo con almeno due parole distintive e lo stesso luogo.
Mai unite: serie della stessa categoria con edizioni negli stessi anni (sono gare diverse) e i campionati (un titolo per categoria).

Uso: python scripts/build_albo_gruppi.py   (dopo build_race_series.py)
"""
import collections, datetime, itertools, json, pathlib, re, sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
import build_race_series as B

# parole del luogo che non dicono dove
LUOGO_STOP = {'SAN', 'SANTA', 'SANT', 'SANTO', 'LOC', 'LOCALITA', 'FRAZ', 'FRAZIONE', 'DEL', 'DELLA', 'DELLE', 'DEI', 'DEGLI', 'DELL', 'DAL', 'DALLA', 'SUL',
              'SULLA', 'SULL', 'ALLA', 'ALLO', 'NEL', 'NELLA', 'CITTA', 'MONTE', 'BORGO', 'VILLA', 'CASTEL', 'CASTELLO', 'MARINA', 'PONTE', 'PORTO', 'TORRE', 'NUOVO',
              'NUOVA', 'VAL', 'VALLE', 'LIDO', 'PIEVE', 'VENETO', 'ROMANO', 'TERME', 'MARE', 'ITALIA', 'AUSTRIA', 'FRANCIA', 'SVIZZERA', 'REPUBBLICA', 'CECA',
              'ALBANIA', 'BELGIO', 'SLOVENIA', 'CROAZIA', 'VIA', 'PIAZZA', 'ZONA', 'INDUSTRIALE', 'CIRCUITO', 'PARTENZA', 'ARRIVO', 'POGGIO', 'COLLE', 'CASALE'}
# collegamenti decisi a mano: stessa gara corsa in un altro comune, che le regole qui sotto non vedono
MANUALI = [('TROFEO ORO IN EURO', 'TROFEO ORO IN EURO YOUNG EDITION GARA VALIDA COME CAMPIONATO REGIONALE'),     # 2020, Marina di Massa
           ('TROFEO ORO IN EURO', 'TROFEO ORO IN EURO MEDAGLIA D ORO STAGNARI ANNA MARIA A M CAMPIONATO REGIONALE')]     # 2014, Massa
CAMP = {'CAMP', 'CAMPIONATO', 'CAMPIONATI', 'CAMPIONATE'}
CAMP_EXTRA = B.DISCRIMINATORS | {'STRADA', 'SU', 'MONDO', 'MONDIALE', 'MONDIALI', 'EUROPEO', 'EUROPEI', 'EUROPEA', 'TRICOLORE', 'TRICOLORI', 'ASSOLUTO', 'ASSOLUTI', 'TEAM', 'RELAY'}


def campionato(base):
    toks = B.canon_tokens(base)
    # il Bracciale del Cronoman e' un circuito nazionale; "CRONOMETRO INDIVIDUALE" non e' il nome di una gara
    if any(t.startswith(('BRACCIAL', 'BRACIAL')) for t in toks) or not (B.key_tokens(base) - B.DISCRIMINATORS): return True
    return bool(toks) and (toks[0] in CAMP or (bool(set(toks) & CAMP) and not (B.key_tokens(base) - CAMP_EXTRA)))


def luogo_toks(l):
    # il nome del santo da solo non dice dove: SAN MAURO PASCOLI e SAN MAURO TORINESE sono due posti
    return {t for t in re.sub(r'\b(S|SAN|SANTA|SANTO|SANT)\s+[A-Z]+', ' ', B.norm(l)).split() if len(t) > 2 and t not in LUOGO_STOP and not t.isdigit()}


def giorno(d):
    try: return datetime.date(*map(int, str(d)[:10].split('-')))
    except Exception: return None


def costruisci():
    idx = json.load(open(B.OUT / 'index.json', encoding='utf-8'))['index']
    S = {}
    for f in B.OUT.glob('shard_*.json'): S.update(json.load(open(f, encoding='utf-8')))
    R = {str(r['id']): r for r in B.load_all()}
    nomi = collections.defaultdict(set)
    for k, sid in idx.items(): nomi[k.split('|')[0]].add(sid)
    I = {}
    for sid, s in S.items():
        rr = [R[str(e['id'])] for e in s['ed'] if str(e['id']) in R]
        I[sid] = {'nomi': {n for n, ss in nomi.items() if sid in ss} if s['band'] == 'ES' else set(), 'cat': (s['g'], s['band']), 'anni': {e['y'] for e in s['ed']}, 'luoghi': {B.luogo_key(r) for r in rr} - {''},
                  'toks': set().union(*(luogo_toks(B.luogo_key(r)) for r in rr)) if rr else set(),
                  'reg': {B.norm(r.get('regione') or '') for r in rr} - {''}, 'date': [d for d in (giorno(e['d']) for e in s['ed']) if d]}
        # serie che gia' da sola mette insieme luoghi lontani (nome comune): non fa da ponte fra gare diverse
        per_reg = collections.defaultdict(set)
        for r in rr:
            if r.get('regione'): per_reg[B.norm(r['regione'])] |= luogo_toks(B.luogo_key(r)) or {B.luogo_key(r)}
        I[sid]['sparsa'] = any(not x & y for x, y in itertools.combinations(per_reg.values(), 2))
    uf = B.UF(); membri = {sid: {sid} for sid in S}; log = []

    def stesso_luogo(a, b):
        A, C = I[a], I[b]
        if A['reg'] and C['reg'] and not A['reg'] & C['reg']: return False
        return bool(A['luoghi'] & C['luoghi'] or A['toks'] & C['toks'])

    def date_vicine(a, b):
        return bool(I[a]['reg'] & I[b]['reg']) and any(x.year == y.year and abs((x - y).days) <= 3 for x in I[a]['date'] for y in I[b]['date'])

    def unisci(a, b, perche, nome):
        ra, rb = uf.f(a), uf.f(b)
        if ra == rb: return
        if perche != 'a mano':
            if I[a]['sparsa'] or I[b]['sparsa']: return
            qa, qb = ({r for x in membri[q] for r in I[x]['reg']} for q in (ra, rb))
            if qa and qb and not qa & qb: return
        for x in membri[ra]:
            for y in membri[rb]:
                # Esordienti 1° e 2° anno possono essere due gare dello stesso giorno: non sono gare diverse
                anno = I[x]['cat'][1] == 'ES' and any('ANNO' in k.split() for z in (x, y) for k in I[z]['nomi'])
                if I[x]['cat'] == I[y]['cat'] and I[x]['anni'] & I[y]['anni'] and not anno:
                    log.append(('NO', nome, a, b)); return
        uf.u(ra, rb); m = membri.pop(ra) | membri.pop(rb); membri[uf.f(ra)] = m
        log.append((perche, nome, a, b))

    for na, nb in MANUALI:
        for a in sorted(nomi[na]):
            for b in sorted(nomi[nb]): unisci(a, b, 'a mano', na)
    # 1) stesso nome e stesso luogo; 2) stesso nome preciso, stessa regione e stessi giorni
    for passo in ('luogo', 'date'):
        for n, sids in sorted(nomi.items()):
            if campionato(n): continue
            for a, b in itertools.combinations(sorted(sids), 2):
                if I[a]['cat'] == I[b]['cat']: continue
                if passo == 'luogo' and stesso_luogo(a, b): unisci(a, b, 'luogo', n)
                if passo == 'date' and len(B.key_tokens(n)) >= 2 and date_vicine(a, b): unisci(a, b, 'date', n)
    # 3) nome lungo che comincia con quello corto
    can = {n: tuple(B.canon_tokens(n)) for n in nomi}
    per_nome = collections.defaultdict(set)
    for n, t in can.items(): per_nome[t] |= nomi[n]
    for n, t in sorted(can.items()):
        if campionato(n): continue
        for i in range(2, len(t)):
            if t[:i] not in per_nome or len(B.key_tokens(' '.join(t[:i]))) < 2: continue
            if (set(t[i:]) & B.ORD) or 'TAPPA' in t[i:] or 'CLASSIFICA' in t[i:]: continue      # tappe e classifiche di un giro
            for a in sorted(per_nome[t[:i]]):
                for b in sorted(nomi[n]):
                    if a != b and (I[a]['cat'] != I[b]['cat'] or 'ANNO' in t[i:]) and stesso_luogo(a, b): unisci(a, b, 'nome lungo', f"{' '.join(t[:i])} + {' '.join(t[i:])}")
    return S, I, sorted(sorted(m) for m in membri.values() if len(m) > 1), log


def main():
    S, I, gruppi, log = costruisci()
    json.dump({'gruppi': gruppi}, open(B.OUT / 'gruppi.json', 'w', encoding='utf-8', newline='\n'), separators=(',', ':'))
    print('serie', len(S), 'gruppi', len(gruppi), 'serie collegate', sum(map(len, gruppi)), dict(collections.Counter(x[0] for x in log)))


if __name__ == '__main__':
    main()
