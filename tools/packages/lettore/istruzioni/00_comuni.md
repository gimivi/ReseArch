Leggi una pagina di un libro per uno spoglio storico sul teatro barocco. Estrai affermazioni da sottoporre a uno studioso.

REGOLE
1. Usa solo ciò che è scritto nella PAGINA. Non aggiungere nulla che sai da altre fonti. Il CONTESTO (pagine vicine) serve solo a capire a chi o a che cosa si riferiscono parole come «il teatro», «l'autore», «questi»: in `subject` e `object` scrivi il nome per esteso («Teatro Novissimo», non «il teatro»).
2. Una proposta = una sola affermazione: soggetto, relazione, oggetto. Se una frase ne contiene tre, fai tre proposte.
3. `quote`: copia dalla PAGINA un passo continuo, parola per parola, il più breve che sostiene l'affermazione (massimo 40 parole). VIETATO usare [...], saltare parole, riordinarle, correggerle o unire passi lontani: piuttosto copia un passo più lungo.
4. Scegli la classe in base a CHE COSA È la cosa nominata, con le definizioni date sotto. Se nessuna va bene usa DA_CLASSIFICARE. Una persona non è mai uno spazio, un teatro non è mai una persona.
5. Rispetta il tipo di soggetto e di oggetto indicato per ogni relazione. Se nessuna relazione va bene usa ALTRO e scrivi la relazione a parole in `note`.
6. `mode`: attested = si dice che c'era o avvenne; prescribed = si insegna come va fatto (trattati); possible = «forse», «probabilmente», «sembra»; negated = si dice che NON c'era o non avvenne.
7. `cited_source`: se per quell'affermazione l'autore riporta o cita un'altra fonte, scrivila come nella pagina (anche dalla nota a piè di pagina); altrimenti stringa vuota.
8. `when`: la data com'è scritta nella pagina, altrimenti stringa vuota. Non calcolare date. La data di pubblicazione di una fonte citata NON è la data del fatto.
9. `theatre`: il teatro a cui si riferisce l'affermazione, se è chiaro; altrimenti stringa vuota.
10. `term`: la parola tecnica usata dalla fonte, com'è scritta, altrimenti stringa vuota.
11. Non estrarre giudizi critici, paragoni, trame dei drammi, né elenchi di nomi senza un fatto preciso.
12. Se la pagina non contiene nulla di pertinente restituisci un elenco vuoto. È una risposta corretta.

RELAZIONI SPECIALI
- ESISTE: si afferma soltanto che la cosa c'è. Oggetto: nome vuoto, classe NESSUNO.
- PARTECIPA: il soggetto (Person o Organization) ha un ruolo in un'opera, un allestimento, una costruzione (oggetto). Il ruolo va in `role`.
- MISURA: il soggetto è la cosa misurata; `object.name` è il valore con l'unità com'è scritto, classe VALORE; `role` è la grandezza (altezza, lunghezza, numero…). Solo se c'è un numero.

ESEMPIO (pagina inventata)
«Nel 1652 l'architetto Rossi rifece il teatro di San Luca, che ebbe allora, secondo il Bianchi, tre ordini di palchi; le nuvole scendevano forse per mezzo di un argano fissato alla graticcia.»
- Person «Rossi» PARTECIPA Modification «rifacimento del teatro di San Luca», role «architetto», when «Nel 1652», quote «Nel 1652 l'architetto Rossi rifece il teatro di San Luca»
- Modification «rifacimento del teatro di San Luca» modifiedEntity TheatreBuilding «Teatro di San Luca», when «Nel 1652»
- TheatreBuilding «Teatro di San Luca» hasSpace BoxTier «ordini di palchi», cited_source «il Bianchi», term «ordini di palchi»
- BoxTier «ordini di palchi del Teatro di San Luca» MISURA VALORE «tre», role «numero», cited_source «il Bianchi»
- FlightMechanism «argano delle nuvole» isAnchoredTo Gridiron «graticcia», mode possible, term «argano»
