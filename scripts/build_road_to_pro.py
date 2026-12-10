"""Road to Pro: dai riscontri UCI (lavoro in road-to-pro/, fuori dal repository) al file
data/road-to-pro.json letto dalla pagina /road-to-pro del sito.

Uso:
    python scripts/build_road_to_pro.py --sorgente ..\\italiacrit\\road-to-pro\\archivio\\perimetro\\italiani.json

Ogni riga e' un italiano che in quell'anno compare per la prima volta in una squadra UCI
(Continental, ProTeam, WorldTeam), sale di livello, oppure e' stagista. Il collegamento alla
scheda ICS si mette solo quando l'abbinamento e' sicuro (riscontro manuale, nome e squadra,
nome e classi d'eta): gli abbinamenti per solo nome restano senza collegamento.
Non si pubblicano date di nascita ne' altri dati personali oltre al nome.
"""
import argparse
import json
import os
import re
from datetime import date

SICURI = {'riscontro_manuale', 'nome_e_squadra', 'nome_e_classi_eta_ics'}
TIPI = {'prima_stabile_osservata': 'p', 'gia_registrato': 'g', 'stage': 's', 'cronologia_da_verificare': 'p'}
LIVELLI = {'WT', 'PRO', 'CT'}


def bello(s):
    """MARIO ROSSI -> Mario Rossi, D'ALESSIO -> D'Alessio (le sigle corte restano maiuscole)."""
    s = re.sub(r'\s+', ' ', str(s or '')).strip()
    if not s:
        return ''
    if s != s.upper():
        return s
    return re.sub(r"[A-Za-zÀ-ÿ]+", lambda m: m.group(0).capitalize(), s.lower())


SIGLE = {'EF', 'UAE', 'LIV', 'AG', 'DSM', 'BMC', 'CCC', 'ISD', 'IAM', 'UCI', 'USA', 'ITA', 'SAE'}
VOCALI = set('AEIOUY')


def squadra(s):
    """Nomi squadra UCI in maiuscolo: parole con l'iniziale maiuscola; restano maiuscole le sigle
    (EF, UAE...) e le parole corte senza vocali (CSF, FDJ, NSN, BTC)."""
    s = re.sub(r'\s+', ' ', str(s or '')).strip()
    if s != s.upper():
        return s
    def parola(m):
        w = m.group(0)
        if w in SIGLE or (len(w) <= 4 and not (set(w) & VOCALI)):
            return w
        return w.capitalize()
    return re.sub(r"[A-Za-zÀ-ÿ]+", parola, s)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--sorgente', required=True)
    ap.add_argument('--uscita', default=os.path.join(os.path.dirname(__file__), '..', 'data', 'road-to-pro.json'))
    a = ap.parse_args()
    righe = json.load(open(a.sorgente, encoding='utf-8'))
    out = []
    for x in righe:
        liv = x.get('categoria_normalizzata')
        if liv not in LIVELLI:
            continue
        tipo = TIPI.get(x.get('stato_prima_registrazione'))
        if not tipo:
            continue
        ics = x.get('id_atleta_ics') if x.get('stato_abbinamento') in SICURI else None
        societa = x.get('ultime_societa_ics_documentate') or []
        if isinstance(societa, str):
            try:
                societa = json.loads(societa)
            except ValueError:
                societa = [societa]
        da = da_liv = ''
        if tipo == 'g' and x.get('squadra_uci_precedente'):
            da, da_liv = squadra(x['squadra_uci_precedente']), x.get('categoria_uci_precedente') or ''
        elif societa:
            da = squadra(societa[-1])
        out.append({
            'a': int(x['anno']),
            'n': f"{bello(x.get('cognome'))} {bello(x.get('nome'))}".strip(),
            'g': x.get('genere') or 'M',
            'l': liv,
            's': squadra(x.get('squadra')),
            't': tipo,
            **({'id': ics} if ics else {}),
            **({'da': da} if da else {}),
            **({'dl': da_liv} if da_liv in LIVELLI else {}),
            **({'dy': x['ultima_stagione_ics_documentata']} if tipo != 'g' and da and x.get('ultima_stagione_ics_documentata') else {}),
            **({'max': x['massimo_livello_stabile_osservato']} if x.get('massimo_livello_stabile_osservato') in LIVELLI else {}),
        })
    out.sort(key=lambda r: (-r['a'], {'WT': 0, 'PRO': 1, 'CT': 2}[r['l']], r['n']))
    dati = {'aggiornato': date.today().isoformat(), 'fonte': 'Registri squadre UCI incrociati con lo storico ICS', 'righe': out}
    os.makedirs(os.path.dirname(os.path.abspath(a.uscita)), exist_ok=True)
    with open(a.uscita, 'w', encoding='utf-8') as f:
        json.dump(dati, f, ensure_ascii=False, separators=(',', ':'))
    print(f'{len(out)} righe -> {a.uscita} ({os.path.getsize(a.uscita) // 1024} KB)')


if __name__ == '__main__':
    main()
