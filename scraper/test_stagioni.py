"""Passaggio di stagione su strada: il calendario nuovo compare subito, le classifiche cambiano solo con i primi risultati.
Lavora in una cartella temporanea, senza rete e senza chiavi.   Uso: python scraper/test_stagioni.py"""
import asyncio, contextlib, io, json, os, sys, tempfile, unittest
from datetime import datetime
from pathlib import Path
from unittest import mock

sys.path[:0] = [str(Path(__file__).parent), str(Path(__file__).parent.parent / "scripts")]
import calendar_scraper
import fci_complete_scraper as f
import members_calendar_sync as m
import race_details_scraper as dettagli
from bs4 import BeautifulSoup


def gara(data, nome, corridori):
    righe = "".join(f"<tr><th>{i}&deg;</th><td>{c}</td><td>{s}</td><td></td></tr>" for i, (c, s) in enumerate(corridori, 1))
    return (f'<div><div class="fs-5"><b><font color="#1a8ad8">ALLIEVI</font></b><br>{data} - TOSCANA<br>PISTOIA (PT)</div>'
            f'<h4>{nome}</h4><div class="fs-6">di Km. 60,000 alla media di 40,000 Km/h</div><table>{righe}</table></div>')


def voce(data, nome):
    return {"id": f"{f.slug(nome)}_{data}", "fci_id": f.slug(nome + data), "nome": nome, "data": data, "tipo": "regionale", "moltiplicatore": 1,
            "campionato_regionale": False, "campionato_italiano": False, "regione": "TOSCANA", "categoria": "Allievi", "luogo": "PISTOIA"}


G26 = gara("2026-05-03", "TROFEO MAGGIO", [("ROSSI MARIO", "CLUB A"), ("BIANCHI UGO", "CLUB B")])
G27 = gara("2027-02-28", "TROFEO INVERNO", [("VERDI LUCA", "CLUB C"), ("ROSSI MARIO", "CLUB D")])
CAL = {2026: [voce("2026-05-03", "TROFEO MAGGIO")], 2027: [voce("2027-02-28", "TROFEO INVERNO"), voce("2027-05-02", "TROFEO MAGGIO")]}


class Stagioni(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.addCleanup(lambda: [h.close() for h in f.logging.root.handlers])
        self.dir = Path(tmp.name)
        self.giro("2026-10-25", G26)

    def giro(self, oggi, pagina, anno=None, cal=CAL, recente=False):
        env = {k: v for k, v in os.environ.items() if k not in ("SUPABASE_URL", "SUPABASE_SECRET", "ITC_SEASON")}
        if anno: env["ITC_SEASON"] = str(anno)
        if not recente: (self.dir / "calendar_last_scrape.json").unlink(missing_ok=True)   # come se fossero passate piu' di 20 ore
        self.anni = []
        def calendario(y):
            self.anni.append(y)
            if isinstance(cal.get(y), Exception): raise cal[y]
            return [dict(g) for g in cal.get(y, [])]
        letture = [pagina] if not isinstance(pagina, list) else list(pagina)
        def leggi_pagina(url, s):   # una lista = risposte diverse a ogni lettura; None = sito irraggiungibile
            p = letture.pop(0) if len(letture) > 1 else letture[0]
            return (None, "") if p is None else (BeautifulSoup(p, "html.parser"), p)
        with mock.patch.dict(os.environ, env, clear=True), mock.patch.object(f, "DATA_DIR", self.dir), \
             mock.patch.object(f, "_oggi", lambda: datetime.fromisoformat(oggi)), mock.patch.object(f, "scrape_calendar_fci", calendario), \
             mock.patch.object(f, "get_page", leggi_pagina), contextlib.redirect_stdout(io.StringIO()):
            asyncio.run(f.run_cycle())

    def leggi(self, nome):
        return json.loads((self.dir / nome).read_text(encoding="utf-8"))

    def anni_di(self, nome):
        return sorted({x["data"][:4] for x in self.leggi(nome)})

    def in_vista(self):
        return self.leggi("seasons/index.json")["current"], sorted(self.leggi("athletes.json")), [r["atleta_id"] for r in self.leggi("rankings/AL_M.json")]

    def test_da_novembre_il_calendario_nuovo_e_gia_li(self):
        self.assertEqual(self.anni, [2026])
        self.giro("2026-12-31", G26)
        self.assertEqual(self.anni, [2026, 2027])
        self.assertEqual(self.anni_di("calendar.json"), ["2026", "2027"])
        self.assertEqual(self.anni_di("seasons/2026/calendar.json"), ["2026"])
        self.assertEqual(self.in_vista(), (2026, ["BIANCHI_UGO", "ROSSI_MARIO"], ["ROSSI_MARIO", "BIANCHI_UGO"]))

    def test_da_gennaio_senza_risultati_resta_il_2026(self):
        for pagina in (G26, "", None, gara("2027-06-01", "GARA CON DATA SBAGLIATA", [("NERI PINO", "CLUB E")])):
            self.giro("2027-01-15", pagina)
            self.assertEqual(self.in_vista(), (2026, ["BIANCHI_UGO", "ROSSI_MARIO"], ["ROSSI_MARIO", "BIANCHI_UGO"]))
            self.assertEqual(self.anni_di("calendar.json"), ["2026", "2027"])
            self.assertFalse((self.dir / "seasons/2027").exists())

    def test_coi_primi_risultati_passa_da_solo_e_il_2026_resta_in_archivio(self):
        self.giro("2027-01-15", G26)
        prima = {n: self.leggi(f"seasons/2026/{n}.json") for n in ("results_raw", "athletes", "teams", "calendar", "rankings/AL_M")}
        self.assertEqual(self.leggi("seasons/2026/meta.json")["manuali_contati"], self.leggi("rankings_extra_included.json"))   # il sito aggiunge solo le altre
        for _ in range(2):   # anche il giro dopo il cambio non tocca l'archivio
            self.giro("2027-03-01", G27 + G26)
            self.assertEqual(self.in_vista(), (2027, ["ROSSI_MARIO", "VERDI_LUCA"], ["VERDI_LUCA", "ROSSI_MARIO"]))
            self.assertEqual(self.leggi("seasons/index.json")["seasons"], ["2026", "2027"])
            for n in ("results_raw.json", "calendar.json", "seasons/2027/results_raw.json", "seasons/2027/calendar.json"):
                self.assertEqual(self.anni_di(n), ["2027"], n)
            self.assertEqual({n: self.leggi(f"seasons/2026/{n}.json") for n in prima}, prima)
            rossi = self.leggi("athletes.json")["ROSSI_MARIO"]
            self.assertEqual((rossi["punti_totali"], rossi["team_id"], len(rossi["risultati"])), (12, "CLUB_D", 1))

    def test_fci_che_cade_durante_il_cambio_non_svuota_nulla(self):
        for dopo in ("", None):
            self.setUp()
            self.giro("2027-02-06", [gara("2027-02-05", "PRIMA GARA", [("VERDI LUCA", "CLUB C")]), dopo])
            self.assertEqual(self.in_vista(), (2027, ["VERDI_LUCA"], ["VERDI_LUCA"]))
            self.assertEqual(len(self.leggi("seasons/2026/results_raw.json")), 2)
            self.giro("2027-02-07", dopo)   # e i giri seguenti a vuoto tengono i risultati gia' presi
            self.assertEqual(self.in_vista(), (2027, ["VERDI_LUCA"], ["VERDI_LUCA"]))

    def test_al_cambio_la_tendenza_non_confronta_i_due_anni(self):
        self.giro("2027-03-01", G27 + G26)
        self.assertEqual([r["trend"] for r in self.leggi("rankings/AL_M.json")], [None, None])

    def test_classifiche_vuote_nelle_categorie_senza_gare(self):
        (self.dir / "rankings/JUN_M.json").write_text('[{"atleta_id": "VECCHIO"}]', encoding="utf-8")
        self.giro("2027-03-01", G27 + G26)
        self.assertEqual(self.leggi("rankings/JUN_M.json"), [])

    def test_calendario_nuovo_illeggibile_non_ferma_la_stagione(self):
        self.giro("2026-12-31", G26, cal={**CAL, 2027: RuntimeError("markup")})
        self.assertEqual(self.in_vista()[0], 2026)

    def test_dati_svuotati_ripartono_dall_archivio(self):
        for n in ("results_raw.json", "calendar.json"):
            (self.dir / n).write_text("[]", encoding="utf-8")
        self.giro("2027-01-15", "")
        self.assertEqual(self.in_vista()[0:2], (2026, ["BIANCHI_UGO", "ROSSI_MARIO"]))
        self.assertEqual(self.anni_di("seasons/2026/calendar.json"), ["2026"])

    def test_gare_sparite_dalla_fci_tolte_a_ogni_giro(self):
        sparite = json.loads((Path(__file__).parent / "gare_sparite.json").read_text(encoding="utf-8"))["ids"]
        self.assertGreaterEqual(len(sparite), 8)
        righe = [{**voce("2026-12-31", "GP"), "id": i, "fci_id": "179983"} for i in sparite]
        buona = {**voce("2026-12-31", "ALTRA GARA"), "fci_id": "179983"}   # stesso numero FCI ma altra gara: resta
        cal = {**CAL, 2026: CAL[2026] + righe + [buona]}
        self.giro("2026-12-31", G26)
        for recente in (True, False):   # calendario letto da poco (non si riscarica) e riscaricato con le righe ancora dentro
            for n in ("calendar.json", "seasons/2026/calendar.json"):
                (self.dir / n).write_text(json.dumps(self.leggi(n) + righe + ([buona] if recente else [])), encoding="utf-8")
            self.giro("2026-12-31", G26, cal=cal, recente=recente)
            self.assertEqual(self.anni, [] if recente else [2026, 2027])
            for n, altre in (("calendar.json", 2), ("seasons/2026/calendar.json", 0)):
                ids = [g["id"] for g in self.leggi(n)]
                self.assertFalse(set(ids) & set(sparite), n)
                self.assertEqual(ids.count(buona["id"]), 1, n)
                self.assertEqual(len(ids), 2 + altre, n)

    def test_corsa_a_tappe_resta_divisa_e_tiene_il_moltiplicatore(self):
        nome = "74^ COPPA DEL MOBILIO"
        def riga(data, n, m=2): return {**voce(data, n), "fci_id": "179002", "tipo": "nazionale", "moltiplicatore": m}
        divise = [riga("2026-10-12", nome + " PRIMA TAPPA"), riga("2026-10-13", nome + " SECONDA TAPPA"), riga("2026-10-13", nome + " CLASSIFICA GENERALE", 3)]
        (self.dir / "calendar.json").write_text(json.dumps(CAL[2026] + divise), encoding="utf-8")
        self.giro("2026-10-25", G26, cal={**CAL, 2026: CAL[2026] + [riga("2026-10-13", nome)]})
        self.assertEqual({g["id"] for g in self.leggi("calendar.json") if "MOBILIO" in g["id"]}, {g["id"] for g in divise})
        mappa = {"2026-10-12": divise[:1]}   # resta solo la prima tappa: cronometro e gara in linea sono della stessa corsa
        for n, atteso in ((nome + " - CRONOMETRO", (2, "nazionale")), (nome + " - CLASSIFICA GENERALE", (3, "nazionale")), ("COPPA DEL MOBILIO ALLIEVI", (1, "regionale"))):
            self.assertEqual(f.resolve_multiplier(n, "2026-10-13", mappa)[:2], atteso, n)
        self.assertEqual(f.resolve_multiplier(nome + " - CRONOMETRO", "2026-11-13", mappa)[0], 1)

    def test_calendario_nuovo_scaricato_subito_anche_se_letto_da_poco(self):
        self.giro("2026-12-31", G26, recente=True)   # la lettura del 25 ottobre risulta fatta adesso, ma il 2027 manca
        self.assertEqual(self.anni, [2026, 2027])
        self.assertEqual(self.anni_di("calendar.json"), ["2026", "2027"])

    def test_anno_passato_rifiutato(self):
        with self.assertRaises(SystemExit):
            self.giro("2026-12-31", G26, anno=2025)
        self.assertEqual(self.in_vista()[0], 2026)


class Calendario(unittest.TestCase):
    def test_gare_di_un_altro_anno_scartate(self):
        # per un anno che non ha ancora, la FCI risponde con le gare dell'anno in corso
        def riga(d): return f'<a class="wp-race-info"><div class="wp-race-date">{d}</div><span class="wp-race-details">GARA</span></a>'
        pagina = mock.Mock(text=riga("01 Marzo 2026") + riga("07 Marzo 2027") + '<div class="fci-race-summary">2 gare Pagina 1 di 1</div>')
        with mock.patch.object(calendar_scraper.requests.Session, "get", return_value=pagina), contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual([g["data"] for g in calendar_scraper.scrape_calendar_fci(2027)], ["2027-03-07"])
            self.assertEqual(calendar_scraper.scrape_calendar_fci(2028), [])


class RegioniDalleSchede(unittest.TestCase):
    def test_regione_mancante_dalla_provincia_della_gara(self):
        def scheda(gara, org): return {"info": [f"INFORMAZIONI GENERALI Localita: X <br><b>Provincia:</b> {gara} <br><b>Categoria:</b> Y ORGANIZZATORE <br><b>Nome:</b> Z <br><b>Provincia:</b> {org} <br>"]}
        cal = [{"id": i, "regione": r} for i, r in (("BIANCHE", ""), ("SCRITTA", "LAZIO"), ("SENZA_PROVINCIA", ""), ("SENZA_SCHEDA", ""), ("AOSTA", ""))]
        with contextlib.redirect_stdout(io.StringIO()):
            dettagli.completa_regioni(cal, {"BIANCHE": scheda("SI", "MI"), "SCRITTA": scheda("SI", "MI"), "SENZA_PROVINCIA": scheda("", "MI"), "AOSTA": scheda("AO", "MI")})
        # mai la provincia dell'organizzatore (Milano)
        self.assertEqual([c["regione"] for c in cal], ["TOSCANA", "LAZIO", "", "", "VAL D AOSTA"])


class ControlloMembers(unittest.TestCase):
    """Elenco delle gare annullate o sparite: confronto fra il nostro calendario e quello Members, senza rete."""
    OGGI = datetime(2027, 4, 1).date()

    def setUp(self):
        self.cal = [{"id": f"GARA{n}_2027-06-01", "fci_id": str(n), "nome": f"TROFEO PAESE{n}", "data": "2027-06-01", "luogo": f"PAESE{n}", "tipo": "regionale"} for n in range(60)]
        self.mem = {g["fci_id"]: {"id": g["fci_id"], "nome": g["nome"], "data": g["data"], "luogo": g["luogo"]} for g in self.cal}

    def confronta(self, res=(), tolte=None, oggi=OGGI):
        with contextlib.redirect_stdout(io.StringIO()):
            return m.confronta(self.cal, res, self.mem, tolte or {}, oggi)

    def test_calendari_uguali(self):
        self.assertEqual(self.confronta(tolte={"VECCHIA_2026-05-01": "x"})[0], {"VECCHIA_2026-05-01": "x"})

    def test_sparita_e_rinviata(self):
        del self.mem["3"]
        self.mem["4"]["nome"] = "RINVIATA TROFEO PAESE4"
        ids, rapporto = self.confronta()
        self.assertEqual(set(ids), {"GARA3_2027-06-01", "GARA4_2027-06-01", "RINVIATA_TROFEO_PAESE4_2027-06-01"})
        self.assertEqual(len(rapporto["tolte"]), 2)

    def test_gara_con_risultati_mai_toccata(self):
        del self.mem["3"]
        ids, rapporto = self.confronta(res=[{"data": "2027-06-01", "nome_gara": "TROFEO PAESE3 GARA UNICA"}])
        self.assertEqual((ids, len(rapporto["da_controllare"])), ({}, 1))

    def test_gara_rimessa_in_calendario(self):
        self.assertEqual(self.confronta(tolte={"TROFEO_PAESE5_2027-06-01": "sparita"})[0], {})

    def test_tappe_con_una_riga_sola_su_members(self):
        self.cal += [{"id": f"T{g}", "nome": f"GIRO PROVA {t} TAPPA", "data": f"2027-07-0{g}", "luogo": "", "tipo": "nazionale"} for g, t in ((1, "PRIMA"), (3, "TERZA"))]
        self.mem["999"] = {"id": "999", "nome": "GIRO PROVA", "data": "2027-07-01", "luogo": "ROMA"}
        self.assertEqual(self.confronta()[0], {})

    def test_lettura_sbagliata_non_scrive(self):
        tutte = self.mem
        for restano in (0, 20, 52):   # sito vuoto, a meta', e sopra la soglia di fiducia ma sotto quella delle gare ritrovate
            self.mem = dict(list(tutte.items())[:restano])
            if restano == 52: self.cal += [{**g, "id": "B" + g["id"], "fci_id": "9" + g["fci_id"], "nome": "COPPA " + g["luogo"] + "B", "luogo": "ALTROVE"} for g in self.cal[:20]]
            with self.assertRaises(RuntimeError): self.confronta()

    def test_da_novembre_guarda_anche_l_anno_dopo(self):
        self.assertEqual(m.finestra(datetime(2027, 11, 4).date())[1].year, 2028)
        self.assertEqual(m.finestra(self.OGGI)[1].year, 2027)


if __name__ == "__main__":
    unittest.main()
