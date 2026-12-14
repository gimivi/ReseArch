-- =============================================================================
-- ReseArch - Template dei mod_spec per l\'App PSG (panorami sferici) - 2026-12-08
-- =============================================================================
-- Da eseguire sul database esistente. Si può rieseguire: prima toglie i template PSG con gli
-- stessi nomi. tpl_id lasciato all\'AUTO_INCREMENT (nel database ci sono template oltre il 40).
-- Documentazione: _doc/module-psg-panorama.md
-- =============================================================================

SET NAMES utf8mb4;
START TRANSACTION;

DELETE FROM `mod_spec_templates` WHERE `app_cod` = 'PSG' AND `tpl_name` IN ('PSG — Panorama', 'PSG — Panorama per misure', 'PSG — Visita virtuale');

INSERT INTO `mod_spec_templates` (`app_cod`, `tpl_name`, `tpl_level`, `tpl_help`, `tpl_spec`, `tpl_sort`, `is_active`) VALUES
('PSG', 'PSG — Panorama', 'base', 'Panorama sferico (Photo Sphere Viewer). Il FILE del modello è il panorama:
- immagine equirettangolare 2:1 (.jpg/.png) entro il limite della scheda grafica, oppure
- descrittore DeepZoom .dzi con la cartella <nome>_files ACCANTO (stessa sottocartella del WorkPackage, via FTP). Si genera con ReseArchTools\\PSB2Pyramid, modalità "panorama" (tasselli 512, overlap 0, larghezza 512 × 2^n).
Campi del blocco psg (tutti facoltativi):
- start: vista iniziale; yaw e pitch in gradi, zoom 0–100. Si imposta anche dalla finestra Viste ("usa come vista iniziale").
- resolution: spicchi della sfera, potenza di 2. 128 basta per guardare; 256 (predefinito) rette senza ondulazioni fino a FOV 5°; 512 per misurare.
- minFov: campo visivo minimo in gradi = zoom massimo (predefinito 5).
- filters: filtri immagine riapplicati all\'apertura; chiavi brightness, contrast, saturation (0–200, neutro 100), hue (−180…180, neutro 0), grayscale, sepia, invert (0–100, neutro 0). Vuoto = nessun filtro. Si imposta anche dalla finestra Filtri con "Salva nel modello" (dal livello autore).
- description: testo HTML semplice del pulsante Informazioni (vuoto = descrizione del modello).
- nadir: {"image": "logo.png", "size": 30}: immagine al posto del treppiede (file nella cartella del modello, diametro in gradi).
- panoData: solo per panorami ritagliati (immagini, non .dzi): {"fullWidth", "fullHeight", "croppedX", "croppedY"}.
- hoverScale: true o un fattore (es. 1.5): i segnaposto si ingrandiscono al passaggio del mouse.
views, points e annotations (W3C Web Annotation) li scrive l\'App con "Salva nel modello": non serve compilarli.
Fuori dal blocco psg:
- css: ["annotazioni.css"] file nella cartella del modello; classi .psg-anno, .psg-anno-point/-rect/-polygon/-line, .psg-layer-<livello>, .psg-tag-<tag>, .psg-anno-selected, .psg-anno-tip, .psg-point, .psg-link, .psg-hud
- cssText: CSS scritto qui.', '{"psg": {"start": {"yaw": 0, "pitch": 0, "zoom": 30}, "resolution": 256, "minFov": 5, "filters": {}}, "css": []}', 10, 1),
('PSG', 'PSG — Panorama per misure', 'advanced', 'Come "PSG — Panorama", con impostazioni per collimare punti e misurare (intersezione in avanti):
- resolution 512: la sfera non deforma le direzioni nemmeno con lo zoom spinto;
- minFov 1: zoom fin oltre la scala 1:1 (il puntino rosso dopo il livello segnala che l\'immagine si sgrana).
- filters: come in \"PSG — Panorama\"; per collimare conviene un contrasto più alto (es. {\"contrast\": 130}).
I punti (finestra Punti, Az/Ze in gradi decimali e pixel dell\'immagine) si salvano in psg.points con "Salva nel modello".', '{"psg": {"start": {"yaw": 0, "pitch": 0, "zoom": 30}, "resolution": 512, "minFov": 1, "filters": {}}}', 20, 1),
('PSG', 'PSG — Visita virtuale', 'advanced', 'Visita fra i panorami dell\'oggetto: ogni panorama è un modello dell\'oggetto (stesso tipo per tutti: solo .dzi oppure solo immagini). Questo template va nel PRIMO modello.
- tour.links: per ogni mod_id di partenza, le frecce verso gli altri panorami: to = mod_id di arrivo, az/ze = posizione della freccia in gradi, label = etichetta.
Non serve scriverli a mano: finestra Visita → "Nuovo collegamento verso…" → Posiziona (clic sul panorama) → Salva. Sostituire 101/102 con i mod_id veri.
Vista iniziale, viste, punti e annotazioni restano nel mod_spec di ciascun panorama.', '{"psg": {"start": {"yaw": 0, "pitch": 0, "zoom": 30}, "resolution": 256, "tour": {"links": {"101": [{"to": 102, "az": 90, "ze": 95, "label": "Sala 2"}], "102": [{"to": 101, "az": 270, "ze": 95, "label": "Sala 1"}]}}}}', 30, 1);

COMMIT;
