r"""Prepara l'SQL che carica le proposte di una fonte in ReseArch (tabella bt_proposal + annotazioni PDF).

    py esporta_proposte.py <id>                               tutte le proposte lette finora
    py esporta_proposte.py <id> --giudizi giudizi.json        con i giudizi esportati dalla pagina di revisione
    py esporta_proposte.py <id> --utente 12                   annotazioni a nome dell'utente 12 di ReseArch

Scrive lavoro\<id>\proposte.sql, da importare in phpMyAdmin nel database dei dati (Sql380631_2),
dopo 09_annotazioni_pdf.sql e 10_proposte.sql. Si può rilanciare dopo nuove letture:
  - le proposte già caricate (stessa fonte e stessa impronta) restano come sono;
  - le proposte nuove vengono aggiunte, ciascuna con la sua annotazione nel PDF;
  - nelle pagine lette, le proposte mai toccate (proposed, senza revisione) che le letture non danno più
    vengono tolte insieme alla loro annotazione; quelle validate o commentate restano sempre.
In fonti.json la fonte deve avere "mod_id": il modello PDF della fonte in ReseArch, con
"highlights": "scaenae" nel suo mod_spec.
"""
import argparse, json, os, sys

QUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, QUI)
os.chdir(QUI)
import lettore as L

ESITI = {"giusta": "accepted", "sbagliata": "rejected", "dubbia": "doubtful"}


def q(s):
    """Valore SQL fra apici (MySQL con backslash come carattere di escape)."""
    if s is None:
        return "NULL"
    return "'" + str(s).replace("\\", "\\\\").replace("'", "''").replace("\0", "") + "'"


def corto(s, n):
    s = str(s or "")
    return s if len(s) <= n else s[:n - 1] + "…"


def main():
    ap = argparse.ArgumentParser(description="SQL delle proposte di una fonte per ReseArch")
    ap.add_argument("fonte")
    ap.add_argument("--giudizi", help="file JSON esportato dalla pagina di revisione («Esporta giudizi»)")
    ap.add_argument("--utente", type=int, help="users.id di ReseArch da scrivere come autore delle annotazioni")
    a = ap.parse_args()

    cfg = L.leggi_json("fonti.json")
    fonte = next((f for f in cfg["fonti"] if f["id"] == a.fonte), None)
    if not fonte:
        sys.exit("Fonte sconosciuta. Disponibili: " + ", ".join(f["id"] for f in cfg["fonti"]))
    mod_id = fonte.get("mod_id")
    if not isinstance(mod_id, int) or mod_id <= 0:
        sys.exit(f'Manca "mod_id" per {a.fonte} in fonti.json: il numero del modello PDF della fonte in ReseArch.')
    indice = L.leggi_json(rf"lavoro\{fonte['id']}\indice.json")
    if not indice:
        sys.exit(f"La fonte {a.fonte} non è ancora stata letta (manca lavoro\\{fonte['id']}\\indice.json).")

    proposte, _testi = L.raccogli(fonte, indice)
    verifiche = L.leggi_json(rf"lavoro\{fonte['id']}\verifiche.json", {})
    giudizi = {}
    if a.giudizi:
        g = L.leggi_json(a.giudizi) if not os.path.isabs(a.giudizi) else json.load(open(a.giudizi, encoding="utf-8"))
        if g.get("fonte") and g["fonte"] != fonte["id"]:
            sys.exit(f"Il file dei giudizi è della fonte {g['fonte']}, non di {fonte['id']}.")
        giudizi = {k: v for k, v in (g.get("proposte") or {}).items() if v.get("esito") in ESITI or v.get("commento")}

    cartella = L.percorso("lavoro", fonte["id"], "letture")
    lette = sorted({f.split("_")[0] for f in os.listdir(cartella) if f.endswith(".json")}) if os.path.isdir(cartella) else []
    stampata = {p["id"]: p.get("stampata") or None for p in indice}
    modello = cfg["modelli"]["lettura"]
    utente = str(a.utente) if a.utente else "NULL"
    sk = q(fonte["id"])
    tipi = sorted({"Lettura: " + x["letture"][0] for x in proposte}) or ["Lettura: documenti"]

    out = [f"-- Proposte di {fonte['id']} ({fonte.get('autore', '')}, {fonte.get('titolo', '')}) per ReseArch",
           f"-- Generato da esporta_proposte.py: {len(proposte)} proposte da {len(lette)} pagine lette; modello PDF {mod_id}.",
           "-- Database dei dati (Sql380631_2), dopo 09_annotazioni_pdf.sql e 10_proposte.sql. Si può rieseguire.",
           "SET NAMES utf8mb4;",
           "-- Modalità rigida per tutta l'importazione: un valore non valido ferma tutto invece di diventare 0 o vuoto.",
           "SET @modo_prima = @@SESSION.sql_mode;",
           "SET SESSION sql_mode = CONCAT_WS(',', @@SESSION.sql_mode, 'STRICT_ALL_TABLES');",
           "START TRANSACTION;", "",
           "-- Controllo: i tipi delle letture usati qui devono esistere in pdf_highlights_type (09_annotazioni_pdf.sql).",
           "-- Se ne manca uno, l'importazione si ferma con: Column 'MANCA_UN_TIPO_Lettura_ESEGUIRE_09_annotazioni_pdf' cannot be null",
           "DROP TEMPORARY TABLE IF EXISTS _controllo_tipi;",
           "CREATE TEMPORARY TABLE _controllo_tipi (MANCA_UN_TIPO_Lettura_ESEGUIRE_09_annotazioni_pdf TINYINT NOT NULL);",
           f"INSERT INTO _controllo_tipi SELECT IF(COUNT(DISTINCT hlt_title) = {len(tipi)}, 1, NULL) FROM pdf_highlights_type "
           f"WHERE hlt_title IN ({', '.join(q(t) for t in tipi)});",
           "DROP TEMPORARY TABLE _controllo_tipi;", ""]

    for x in proposte:
        lettura = x["letture"][0]
        v = verifiche.get(x["id"], {})
        pos = x.get("posizione") or {}
        rects = pos.get("rects") or []
        avvisi = x.get("avvisi", [])
        mancanti = "; ".join(a_[len("nome non nel testo: "):] for a_ in avvisi if a_.startswith("nome non nel testo: "))
        match = "exact" if x["trovata"] >= 1 else "near" if x["trovata"] >= .9 else "not_found"
        etich = corto(f"{x['subject']['name']} — {x['relation']} — {x['object']['name']}", 255)
        out.append(f"-- p. {x['etichetta']} [{', '.join(x['letture'])}] {etich}")
        out.append(
            "INSERT IGNORE INTO bt_proposal (source_key, proposal_hash, mod_id, page_key, page_pdf, page_printed, readings, model, "
            "quote, subject_name, subject_class, relation, object_name, object_class, mode, role, when_text, theatre, term, "
            "cited_source, model_note, quote_match, quote_gaps, missing_names, verify_outcome, verify_reason, verify_model, "
            "position_precision) VALUES ("
            f"{sk}, {q(x['id'])}, {mod_id}, {q(x['pagina'])}, {int(x['pdf'])}, {q(stampata.get(x['pagina']))}, "
            f"{q(','.join(x['letture']))}, {q(modello)}, {q(x['quote'])}, {q(corto(x['subject']['name'], 500))}, "
            f"{q(x['subject']['class'])}, {q(x['relation'])}, {q(corto(x['object']['name'], 500))}, {q(x['object']['class'])}, "
            f"{q(x.get('mode', ''))}, {q(corto(x.get('role'), 255))}, {q(corto(x.get('when'), 255))}, "
            f"{q(corto(x.get('theatre'), 255))}, {q(corto(x.get('term'), 255))}, {q(corto(x.get('cited_source'), 500))}, "
            f"{q(x.get('note') or None)}, '{match}', {1 if 'citazione con salti' in avvisi else 0}, {q(corto(mancanti, 500))}, "
            f"{q(v.get('esito'))}, {q(v.get('motivo'))}, {q(v.get('modello'))}, {q(pos.get('precisione', 'pagina'))});")
        out.append("SET @p = IF(ROW_COUNT() = 1, LAST_INSERT_ID(), NULL);")
        marker = "NULL, NULL" if rects else "0.03, 0.03"     # senza rettangoli (stampe lette come immagine): segno in alto a sinistra
        out.append(
            "INSERT INTO pdf_highlights (mod_id, hlt_id, hl_text, hl_label, hl_note, hl_page, hl_rects, hl_marker_x, hl_marker_y, "
            "hl_user_id, hl_origin, hl_ref) SELECT "
            f"{mod_id}, (SELECT hlt_id FROM pdf_highlights_type WHERE hlt_title = {q('Lettura: ' + lettura)}), "
            f"{q(x['quote'])}, {q(etich)}, {q(x.get('note') or None)}, {int(x['pdf'])}, "
            f"CAST({q(json.dumps(rects))} AS JSON), {marker}, {utente}, 'import', CONCAT('bt_proposal:', @p) "
            "FROM DUAL WHERE @p IS NOT NULL;")
        out.append("SET @h = IF(ROW_COUNT() = 1, LAST_INSERT_ID(), NULL);")
        out.append("UPDATE bt_proposal SET hl_id = @h WHERE id = @p AND @h IS NOT NULL;")
        out.append("")

    # Giudizi della pagina di revisione: solo sulle proposte ancora da validare
    for pid, g in giudizi.items():
        stato = ESITI.get(g.get("esito"))
        out.append(f"UPDATE bt_proposal SET {'status = ' + q(stato) + ', ' if stato else ''}review_comment = {q(g.get('commento') or None)}, "
                   f"reviewed_at = NOW() WHERE source_key = {sk} AND proposal_hash = {q(pid)} AND status = 'proposed' AND reviewed_at IS NULL;")
    if giudizi:
        out.append("")

    # Proposte mai toccate che le letture attuali non danno più (solo nelle pagine lette)
    if lette:
        attuali = ", ".join(q(x["id"]) for x in proposte) or "''"
        pagine = ", ".join(q(p) for p in lette)
        cond = (f"p.source_key = {sk} AND p.status = 'proposed' AND p.reviewed_at IS NULL AND p.review_comment IS NULL "
                f"AND p.page_key IN ({pagine}) AND p.proposal_hash NOT IN ({attuali})")
        out += ["-- Proposte non più date dalle letture, mai toccate: tolte con la loro annotazione",
                f"DELETE h FROM pdf_highlights h JOIN bt_proposal p ON p.hl_id = h.hl_id WHERE {cond};",
                f"DELETE p FROM bt_proposal p WHERE {cond};", ""]

    out += ["COMMIT;", "SET SESSION sql_mode = @modo_prima;", "",
            f"SELECT * FROM bt_v_proposal_summary WHERE source_key = {sk};"]
    dest = rf"lavoro\{fonte['id']}\proposte.sql"
    L.scrivi(dest, "\n".join(out) + "\n")
    print(f"{len(proposte)} proposte da {len(lette)} pagine lette, {len(giudizi)} giudizi.")
    print(L.percorso(dest))


if __name__ == "__main__":
    main()
