r"""Unisce i termini nuovi esportati dalle pagine di revisione (termini_<fonte>.csv) per il Google Sheet.

    py unisci_termini.py <cartella>            tiene solo i termini segnati «da aggiungere»
    py unisci_termini.py <cartella> --tutti    tiene tutti i termini nuovi esportati

Scrive nella cartella:
  nuove_voci_foglio.csv            colonne del foglio (id vuoto): da incollare in fondo al Google Sheet
  varianti_di_voci_esistenti.csv   forme da aggiungere alla colonna «varianti» di una voce che c'è già

Una forma va fra le varianti di una voce esistente quando la nota comincia con «= voce» (es. «= Telaio»),
o quando la forma coincide con una forma del glossario. Le voci con lo stesso lemma o la stessa forma
(anche al plurale) in libri diversi sono unite: fonti, pagine, citazioni e note sono conservate tutte.
Il glossario è quello di fonti.json ("glossario"), come per lettore.py.
"""
import csv, glob, os, re, sys

QUI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, QUI)
os.chdir(QUI)
import lettore


def chiave(f):
    """Forma confrontabile: minuscole, senza punteggiatura ai lati, plurale semplice ridotto."""
    f = re.sub(r"\s+", " ", f.lower()).strip(" .,;:'’\"")
    return re.sub(r"(?<=\w\w\w)[aeio]$", "", f)


def leggi_csv(nome):
    with open(nome, encoding="utf-8-sig", newline="") as fh:
        return list(csv.DictReader(fh, delimiter=";"))


def main():
    if len(sys.argv) < 2:
        sys.exit(__doc__)
    cartella = os.path.abspath(sys.argv[1])
    tutti = "--tutti" in sys.argv
    file = sorted(glob.glob(os.path.join(cartella, "termini_*.csv")))
    if not file:
        sys.exit(f"Nessun termini_*.csv in {cartella}")

    glossario = lettore.carica_termini(lettore.leggi_json("fonti.json"))
    per_forma = {}
    for t in glossario:
        for f in [t["voce"]] + t["varianti"]:
            per_forma.setdefault(chiave(f), t)
    per_voce = {t["voce"].lower(): t for t in glossario}

    gruppi, indice = [], {}           # termini uniti; indice: chiave di forma -> gruppo
    letti = tenuti = 0
    for nome in file:
        for r in leggi_csv(nome):
            letti += 1
            if not tutti and r.get("Da aggiungere", "").strip().lower() not in ("sì", "si", "x", "1"):
                continue
            tenuti += 1
            voce = r["Voce"].strip()
            forme = [voce] + [f.strip() for f in r.get("Altre forme", "").split(",") if f.strip()]
            nota = r.get("Nota", "").strip()
            m = re.match(r"^=\s*(.+?)\s*(?:[.;:]\s*(.*))?$", nota)
            destinazione = None
            if m:
                destinazione = per_voce.get(m.group(1).lower()) or per_forma.get(chiave(m.group(1)))
                if destinazione:
                    nota = (m.group(2) or "").strip()
            destinazione = destinazione or next((per_forma[chiave(f)] for f in forme if chiave(f) in per_forma), None)
            g = next((indice[chiave(f)] for f in forme if chiave(f) in indice), None)
            if g is None:
                g = {"voce": voce, "forme": [], "classi": [], "note": [], "fonti": [], "esempi": [], "dest": destinazione}
                gruppi.append(g)
            g["dest"] = g["dest"] or destinazione
            for f in forme:
                if chiave(f) not in [chiave(x) for x in g["forme"]]:
                    g["forme"].append(f)
                indice.setdefault(chiave(f), g)
            for campo, valore in (("classi", r.get("Classe", "")), ("note", nota)):
                if valore.strip() and valore.strip() not in g[campo]:
                    g[campo].append(valore.strip())
            g["fonti"].append(f"{r.get('Fonte', '').strip()}, pp. {r.get('Pagine', '').strip()}")
            if r.get("Esempio di citazione", "").strip():
                g["esempi"].append(r["Esempio di citazione"].strip())

    nuove = [["id", "voce", "varianti", "definizione_breve", "classe", "usa", "note_lavoro", "modificato_da"]]
    varianti = [["id_voce", "voce_esistente", "forme_da_aggiungere", "fonti", "esempio", "nota"]]
    for g in sorted(gruppi, key=lambda g: g["voce"].lower()):
        if g["dest"]:
            gia = {chiave(f) for f in [g["dest"]["voce"]] + g["dest"]["varianti"]}
            nuove_forme = [f for f in g["forme"] if chiave(f) not in gia]
            if nuove_forme:
                varianti.append([g["dest"]["id"], g["dest"]["voce"], "; ".join(nuove_forme), " | ".join(g["fonti"]),
                                 g["esempi"][0] if g["esempi"] else "", " | ".join(g["note"])])
            continue
        definizione = g["note"][0] if g["note"] else ""
        lavoro = "da letture: " + " | ".join(g["fonti"])
        if len(g["note"]) > 1:
            lavoro += " || altre note: " + " | ".join(g["note"][1:])
        if g["esempi"]:
            lavoro += " || es. " + g["esempi"][0]
        nuove.append(["", g["voce"], "; ".join(g["forme"][1:]), definizione, " / ".join(g["classi"]), "sì", lavoro, ""])

    for nome, righe in (("nuove_voci_foglio.csv", nuove), ("varianti_di_voci_esistenti.csv", varianti)):
        with open(os.path.join(cartella, nome), "w", encoding="utf-8-sig", newline="") as fh:
            csv.writer(fh).writerows(righe)
    print(f"{len(file)} file, {letti} termini letti, {tenuti} tenuti: "
          f"{len(nuove) - 1} voci nuove, {len(varianti) - 1} voci esistenti con forme nuove")
    print(os.path.join(cartella, "nuove_voci_foglio.csv"))
    print(os.path.join(cartella, "varianti_di_voci_esistenti.csv"))


if __name__ == "__main__":
    main()
