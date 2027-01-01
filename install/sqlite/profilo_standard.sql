-- profilo_standard.sql — GENERATO da crea_file_vuoti.py (non modificare a mano: cambiare profilo_standard/)
CREATE TABLE IF NOT EXISTS profile (key TEXT PRIMARY KEY, value TEXT NOT NULL);
INSERT OR IGNORE INTO profile (key, value) VALUES ('title', 'Profilo standard');
INSERT OR IGNORE INTO profile (key, value) VALUES ('rules', 'Leggi una pagina di una fonte per uno spoglio storico. Estrai affermazioni da sottoporre a uno studioso.

REGOLE
1. Usa solo ciò che è scritto nella PAGINA. Non aggiungere nulla che sai da altre fonti. Il CONTESTO (pagine vicine) serve solo a capire a chi o a che cosa si riferiscono parole come «l''edificio», «l''autore», «questi»: in `subject` e `object` scrivi il nome per esteso («Palazzo Ducale», non «il palazzo»).
2. Una proposta = una sola affermazione: soggetto, relazione, oggetto. Se una frase ne contiene tre, fai tre proposte.
3. `quote`: copia dalla PAGINA un passo continuo, parola per parola, il più breve che sostiene l''affermazione (massimo 40 parole). VIETATO usare [...], saltare parole, riordinarle, correggerle o unire passi lontani: piuttosto copia un passo più lungo.
4. Scegli la classe in base a CHE COSA È la cosa nominata, con le definizioni date sotto. Se nessuna va bene usa DA_CLASSIFICARE. Una persona non è mai un luogo, un edificio non è mai una persona.
5. Rispetta il tipo di soggetto e di oggetto indicato per ogni relazione. Se nessuna relazione va bene usa ALTRO e scrivi la relazione a parole in `note`.
6. `mode`: attested = si dice che c''era o avvenne; prescribed = si insegna come va fatto (trattati, manuali); possible = «forse», «probabilmente», «sembra»; negated = si dice che NON c''era o non avvenne.
7. `cited_source`: se per quell''affermazione l''autore riporta o cita un''altra fonte, scrivila come nella pagina (anche dalla nota a piè di pagina); altrimenti stringa vuota.
8. `when`: la data com''è scritta nella pagina, altrimenti stringa vuota. Non calcolare date. La data di pubblicazione di una fonte citata NON è la data del fatto.
9. `place`: il luogo a cui si riferisce l''affermazione, se è chiaro; altrimenti stringa vuota.
10. `term`: la parola tecnica usata dalla fonte, com''è scritta, altrimenti stringa vuota.
11. Non estrarre giudizi critici, paragoni, riassunti di trame, né elenchi di nomi senza un fatto preciso.
12. Se la pagina non contiene nulla di pertinente restituisci un elenco vuoto. È una risposta corretta.

RELAZIONI SPECIALI
- ESISTE: si afferma soltanto che la cosa c''è. Oggetto: nome vuoto, classe NESSUNO.
- PARTECIPA: il soggetto (Person o Organization) ha un ruolo in un evento, un''attività o un''opera (oggetto). Il ruolo va in `role`.
- MISURA: il soggetto è la cosa misurata; `object.name` è il valore con l''unità com''è scritto, classe VALORE; `role` è la grandezza (altezza, lunghezza, numero…). Solo se c''è un numero.

ESEMPIO (pagina inventata)
«Nel 1652 l''architetto Rossi rifece la loggia del palazzo comunale di Lucca, che ebbe allora, secondo il Bianchi, sette arcate; il lavoro fu descritto in una relazione al Consiglio.»
- Person «Rossi» PARTECIPA Activity «rifacimento della loggia del palazzo comunale», role «architetto», when «Nel 1652», quote «Nel 1652 l''architetto Rossi rifece la loggia del palazzo comunale di Lucca»
- Activity «rifacimento della loggia del palazzo comunale» takesPlaceAt Building «palazzo comunale di Lucca», when «Nel 1652», place «Lucca»
- Building «palazzo comunale di Lucca» hasSpatialPart Space «loggia», cited_source «il Bianchi»
- Space «loggia del palazzo comunale di Lucca» MISURA VALORE «sette arcate», role «numero», cited_source «il Bianchi»
- Document «relazione al Consiglio» documents Activity «rifacimento della loggia del palazzo comunale»');
INSERT OR IGNORE INTO profile (key, value) VALUES ('transcription', 'Questa è la pagina di una fonte a stampa o manoscritta. Trascrivila esattamente, parola per parola.
- Nelle stampe antiche la s dentro e all''inizio di parola può essere una S LUNGA (ſ): somiglia a una f ma NON ha il trattino a destra. «ſi» = si, «Caſe» = Case, «paſſare» = passare. Scrivi la s lunga come s.
- Conserva la grafia della fonte: u/v come stampate, accenti, &, h etimologiche, parole oggi scritte in altro modo.
- Ricomponi le parole spezzate a fine riga. Non modernizzare, non aggiungere e non saltare parole. Dove non leggi scrivi [?].
Rispondi solo con la trascrizione.');
INSERT OR IGNORE INTO profile (key, value) VALUES ('verification', 'Controlli una proposta estratta da un libro. Hai solo la CITAZIONE (con le frasi intorno) e l''AFFERMAZIONE.
Rispondi: sostiene = la citazione afferma proprio questo; in_parte = una parte (data, luogo, persona, ruolo, modo) non è nella citazione o nelle frasi intorno; non_sostiene = la citazione non lo dice o dice altro.
Non usare conoscenze esterne. In `motivo` una frase breve.');
INSERT OR IGNORE INTO profile (key, value) VALUES ('max_proposals', '25');
INSERT OR IGNORE INTO profile (key, value) VALUES ('special_classes', '[{"code": "DA_CLASSIFICARE", "hint": "nessuna delle precedenti", "use": "both"}, {"code": "VALORE", "hint": "solo come oggetto di MISURA", "use": "object"}, {"code": "NESSUNO", "hint": "solo come oggetto di ESISTE", "use": "object"}]');
INSERT OR IGNORE INTO profile (key, value) VALUES ('reader_relations', '["ESISTE", "PARTECIPA", "MISURA", "ALTRO"]');
INSERT OR IGNORE INTO profile (key, value) VALUES ('fields', '[{"name": "mode", "type": "enum", "values": ["attested", "prescribed", "possible", "negated"], "column": "mode"}, {"name": "role", "type": "string", "column": "role"}, {"name": "when", "type": "string", "column": "when_text"}, {"name": "place", "type": "string", "column": "place_text"}, {"name": "term", "type": "string", "column": "term"}, {"name": "cited_source", "type": "string", "column": "cited_source"}, {"name": "note", "type": "string", "column": "model_note"}]');
INSERT OR IGNORE INTO profile (key, value) VALUES ('models', '{"reading": "qwen3.8:27b", "verification": "gemma4:26b", "transcription": "qwen3.8:27b"}');
INSERT OR IGNORE INTO profile (key, value) VALUES ('ollama_options', '{"num_ctx": 8192, "temperature": 0, "seed": 1}');
