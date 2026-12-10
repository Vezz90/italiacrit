"""Road to Pro: aggiornamento automatico dai registri pubblici UCI (gira ogni settimana su GitHub).

    python scripts/road_to_pro_auto.py                 # aggiorna data/road-to-pro.json dalle stagioni UCI nuove
    python scripts/road_to_pro_auto.py --senza-rete    # rifa il calcolo solo con lo storico gia salvato (prove)
    python scripts/road_to_pro_auto.py storico --codex <cartella road-to-pro>   # crea lo storico (una volta, in locale)

Lo storico (data/road-to-pro-storico.json) contiene le presenze dei corridori italiani nelle squadre UCI di strada
dal 2005: serve per sapere chi entra per la prima volta in una squadra UCI e chi sale di livello. Gli anni fino a
"fissati_fino" sono quelli del lavoro di verifica fatto in locale e non si toccano; le stagioni successive si
rileggono ogni settimana dall'UCI (lista squadre, lista corridori e, per le squadre con italiani, la scheda squadra
con corridori e stagisti), con poche richieste lente, come fa il sito UCI per chiunque lo consulti.
I passaggi annunciati (data/road-to-pro-annunciati.json) spariscono da soli dalla pagina quando arriva il dato UCI.
"""
import argparse
import json
import os
import re
import sys
import time
import unicodedata
from datetime import date
from html import unescape
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from build_road_to_pro import bello, squadra  # noqa: E402

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA = os.path.join(ROOT, 'data')
STORICO = os.path.join(DATA, 'road-to-pro-storico.json')
USCITA = os.path.join(DATA, 'road-to-pro.json')
UCI = 'https://www.uci.org'
AGENTE = 'Italia Cycling Stats / Road to Pro'
PAUSA = 0.5
LIVELLO = {'WTT': ('WT', 'M'), 'PRT': ('PRO', 'M'), 'CTM': ('CT', 'M'), 'WTW': ('WT', 'F'), 'PRW': ('PRO', 'F'), 'CTW': ('CT', 'F')}
RANGO = {'CT': 1, 'PRO': 2, 'WT': 3}
MODULO = re.compile(r'data-component="TeamDetailsModule"\s+data-props="([^"]+)"')
RUOLI = {'Riders': 'stabile', 'Neo': 'stabile', 'Trainees': 'stagista'}


def norm(s):
    s = unicodedata.normalize('NFKD', str(s or '')).encode('ascii', 'ignore').decode().upper()
    return re.sub(r'[^A-Z ]+', ' ', s).split()


def chiave_nome(cognome, nome):
    return ' '.join(norm(cognome) + norm(nome)[:1])


def leggi(path, default=None):
    try:
        with open(path, encoding='utf-8') as f:
            return json.load(f)
    except FileNotFoundError:
        return default


def scrivi(path, dati, compatto=True):
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(dati, f, ensure_ascii=False, separators=(',', ':') if compatto else None, indent=None if compatto else 1)
    os.replace(tmp, path)


def scarica(url):
    req = Request(url, headers={'User-Agent': AGENTE})
    with urlopen(req, timeout=30) as r:
        return r.read().decode('utf-8')


def lista(tipo, anno):
    righe, pagina = [], 1
    while True:
        d = json.loads(scarica(f'{UCI}/api/{tipo}/ROA/{anno}?page={pagina}&pageSize=10000'))
        righe += d['items']
        if len(righe) >= d['totalItems'] or not d['items']:
            return righe
        pagina += 1
        time.sleep(PAUSA)


def organico(url):
    """Scheda squadra UCI: {url corridore: 'stabile'|'stagista'}."""
    m = MODULO.search(scarica(UCI + url))
    if not m:
        return {}
    ruoli = {}
    for pannello in json.loads(unescape(m[1]))['riders']['panels']:
        ruolo = RUOLI.get(pannello['label'])
        for c in pannello['riders'] if ruolo else []:
            ruoli[c['url']] = ruolo if ruoli.get(c['url'], ruolo) == ruolo else 'stabile'
    return ruoli


def nome_squadra(team_name):
    return re.sub(r'\s*\([^)]*\)\s*$', '', str(team_name or '')).strip()


# ---------- storico (una volta, dal lavoro di verifica in locale) ----------
def crea_storico(codex, fino):
    """Dalla cartella road-to-pro di Codex: presenze italiane (registri UCI 2005-<fino>) e id ICS sicuri."""
    sicuri = {'riscontro_manuale', 'nome_e_squadra', 'nome_e_classi_eta_ics'}
    pres = json.load(open(os.path.join(codex, 'archivio', 'incrocio-uci', 'presenze.json'), encoding='utf-8'))
    uid_di = lambda x: (x.get('url_uci_atleta') or '').rsplit('/', 1)[-1]
    # tutte le stagioni di chi e stato italiano almeno una volta (nei registri vecchi la nazionalita a volte manca)
    italiani = {uid_di(x) for x in pres if x.get('nazionalita_riportata_uci') == 'ITA'} - {''}
    atleti, anni = {}, {}
    for x in pres:
        uid = uid_di(x)
        if uid not in italiani or x.get('categoria_normalizzata') not in RANGO or x['anno'] > fino:
            continue
        a = atleti.setdefault(uid, [bello(x['cognome']), bello(x['nome']), x.get('genere') or 'M', None])
        if x.get('id_atleta_ics') and x.get('stato_abbinamento') in sicuri:
            a[3] = x['id_atleta_ics']
        ruolo = {'stagista': 's'}.get(x.get('ruolo'), 'r')
        anni.setdefault(str(x['anno']), []).append([uid, squadra(x['squadra']), x['categoria_normalizzata'], ruolo])
    return {'fissati_fino': fino, 'aggiornato': date.today().isoformat(), 'atleti': atleti, 'anni': anni}


# ---------- stagioni nuove dall'UCI ----------
def leggi_stagione(anno, storico, ics):
    """Presenze italiane di una stagione dai registri UCI. None se l'UCI non ha ancora la stagione."""
    squadre = lista('teams', anno)
    if not squadre:
        return None
    time.sleep(PAUSA)
    corridori = [c for c in lista('riders', anno) if c.get('countryCode') == 'ITA']
    per_nome = {}
    for s in squadre:
        if s.get('categoryName') in LIVELLO:
            per_nome.setdefault(s['teamName'].upper().strip(), []).append(s)
    schede = {}
    presenze = []
    for c in corridori:
        uid = c['url'].rsplit('/', 1)[-1]
        cand = per_nome.get(nome_squadra(c['teamName']).upper(), [])
        if not cand:
            continue
        # scheda squadra: ruolo (corridore o stagista) e, se due squadre hanno lo stesso nome (uomini e donne), quella giusta
        scelta, ruolo = None, 'r'
        for s in cand:
            if s['url'] not in schede:
                time.sleep(PAUSA)
                try:
                    schede[s['url']] = organico(s['url'])
                except (HTTPError, URLError, TimeoutError, ValueError) as e:
                    if isinstance(e, HTTPError) and e.code in (403, 429):
                        raise   # l'UCI chiede di fermarsi: ci si ferma, niente tentativi per aggirarlo
                    schede[s['url']] = {}
            if c['url'] in schede[s['url']]:
                scelta, ruolo = s, {'stagista': 's'}.get(schede[s['url']][c['url']], 'r')
                break
        if not scelta:
            noto = storico['atleti'].get(uid)
            genere = noto[2] if noto else None
            scelta = next((s for s in cand if genere and LIVELLO[s['categoryName']][1] == genere), cand[0] if len(cand) == 1 else None)
        if not scelta:
            continue
        livello, genere = LIVELLO[scelta['categoryName']]
        if uid not in storico['atleti']:
            storico['atleti'][uid] = [bello(c['familyName']), bello(c['givenName']), genere, abbina(c, genere, ics)]
        presenze.append([uid, squadra(nome_squadra(c['teamName'])), livello, ruolo])
    return presenze


def abbina(c, genere, ics):
    """Scheda ICS solo se il nome e unico tra juniores/under 23/elite dello stesso sesso."""
    k = chiave_nome(c['familyName'], c['givenName'])
    trovati = [i for i, a in ics.items()
               if a.get('genere', 'M') == genere and str(a.get('categoria', '')).split('_')[0] in ('JUN', 'ELI', 'U23')
               and chiave_nome(a.get('cognome'), a.get('nome')) == k]
    return trovati[0] if len(trovati) == 1 else None


# ---------- passaggi di una stagione ----------
def passaggi(anno, storico, ics):
    """Righe della pagina per chi arriva nella stagione <anno>: prima squadra UCI (p), sale di livello (g), stagisti (s)."""
    anni = storico['anni']
    prima = {}
    for y, pp in anni.items():
        for uid, s, liv, ruolo in pp:
            if int(y) < anno and ruolo == 'r':
                prima.setdefault(uid, []).append((int(y), s, liv))
    massimo = {}
    for y, pp in anni.items():
        for uid, s, liv, ruolo in pp:
            if ruolo == 'r' and RANGO[liv] > RANGO.get(massimo.get(uid), 0):
                massimo[uid] = liv
    righe = []
    for uid, s, liv, ruolo in anni.get(str(anno), []):
        cognome, nome, genere, ics_id = storico['atleti'][uid]
        r = {'a': anno, 'n': f'{cognome} {nome}'.strip(), 'g': genere, 'l': liv, 's': s}
        if ics_id:
            r['id'] = ics_id
        if ruolo == 's':
            r['t'] = 's'
        else:
            prec = prima.get(uid, [])
            if not prec:
                r['t'] = 'p'
                club = (ics.get(ics_id) or {}).get('team_attuale') if ics_id else None
                if club and norm(club) != norm(s):
                    r['da'] = squadra(club)
            else:
                if RANGO[liv] <= max(RANGO[p[2]] for p in prec):
                    continue          # livello gia raggiunto in passato (anche un ritorno): non e un passaggio
                ultimo = max(y for y, _, _ in prec)
                da = max((p for p in prec if p[0] == ultimo), key=lambda p: RANGO[p[2]])
                r.update({'t': 'g', 'da': da[1], 'dl': da[2]})
        if massimo.get(uid):
            r['max'] = massimo[uid]
        righe.append(r)
    return righe


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('azione', nargs='?', default='aggiorna', choices=['aggiorna', 'storico'])
    ap.add_argument('--codex', help='cartella road-to-pro con il lavoro di verifica (solo per "storico")')
    ap.add_argument('--fino', type=int, default=2026, help='ultimo anno verificato a mano (solo per "storico")')
    ap.add_argument('--senza-rete', action='store_true')
    a = ap.parse_args()

    if a.azione == 'storico':
        if not a.codex:
            ap.error('serve --codex')
        scrivi(STORICO, crea_storico(a.codex, a.fino))
        print('storico scritto:', STORICO)
        return

    storico = leggi(STORICO)
    pagina = leggi(USCITA)
    if not storico or not pagina:
        sys.exit('mancano lo storico o data/road-to-pro.json')
    ics = leggi(os.path.join(DATA, 'athletes.json'), {})
    fissati = storico['fissati_fino']
    oggi = date.today().year
    nuove = []
    for anno in range(fissati + 1, oggi + 2):
        if not a.senza_rete:
            try:
                pres = leggi_stagione(anno, storico, ics)
            except HTTPError as e:
                sys.exit(f'UCI ha risposto {e.code}: mi fermo e riprovo la prossima settimana')
            if pres is None:
                print(f'{anno}: l\'UCI non ha ancora la stagione')
                storico['anni'].pop(str(anno), None)
                continue
            storico['anni'][str(anno)] = pres
            print(f'{anno}: {len(pres)} presenze italiane')
        if str(anno) in storico['anni']:
            nuove += passaggi(anno, storico, ics)

    # le stagioni gia verificate restano come sono; quelle nuove si rifanno ogni volta
    righe = [r for r in pagina['righe'] if r['a'] <= fissati] + nuove
    righe.sort(key=lambda r: (-r['a'], {'WT': 0, 'PRO': 1, 'CT': 2}[r['l']], r['n']))
    if righe != pagina['righe']:
        pagina['righe'] = righe
        pagina['aggiornato'] = date.today().isoformat()
        scrivi(USCITA, pagina)
        print(f'road-to-pro.json aggiornato: {len(nuove)} righe dalle stagioni dopo il {fissati}')
    else:
        print('nessuna novita')
    if not a.senza_rete:
        storico['aggiornato'] = date.today().isoformat()
    scrivi(STORICO, storico)


if __name__ == '__main__':
    main()
