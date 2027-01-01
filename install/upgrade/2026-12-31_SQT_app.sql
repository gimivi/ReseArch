-- =============================================================================
-- ReseArch - App SQT (database SQLite di un oggetto) - 2026-12-31
-- =============================================================================
-- Da eseguire sul database della piattaforma. Si può rieseguire.
-- 1) l'App nel picker della creazione di un oggetto (in prova: "beta");
-- 2) due template del mod_spec (finestra Modelli → Spec).
-- Documentazione: _doc/module-sqt-sqlite.md. Codice: app/model_SQT.mjs, api/sqlite_grid.php.
-- =============================================================================

SET NAMES utf8mb4;
START TRANSACTION;

DELETE FROM `app` WHERE `app_cod` = 'SQT';
INSERT INTO `app` (`app_id`, `app_cod`, `app_title`, `app_description`, `app_access`, `app_status`, `app_sort`)
SELECT COALESCE(MAX(`app_id`), 0) + 1, 'SQT', 'SQLite',
       'Database SQLite di un oggetto (letture delle fonti, glossari, cataloghi), realizzato con Tabulator - https://sqlite.org/',
       'all', 'beta', 225
FROM `app`;

DELETE FROM `mod_spec_templates` WHERE `app_cod` = 'SQT' AND `tpl_name` IN ('SQT — Database SQLite', 'SQT — Lettura delle fonti');

INSERT INTO `mod_spec_templates` (`app_cod`, `tpl_name`, `tpl_level`, `tpl_help`, `tpl_spec`, `tpl_sort`, `is_active`) VALUES
('SQT', 'SQT — Database SQLite', 'base', 'Il FILE del modello è un database SQLite (.sqlite, .sqlite3, .db) nella cartella del WorkPackage. Il menu a sinistra elenca tabelle e viste del file; la griglia è quella di MYS (doppio clic per modificare, ricerca, colonne, nodi dei flow DBS/MYS/*).
Chi può modificare il modello (autori, WP Leader, PI) può modificare il database; gli altri lo consultano. Le viste si modificano solo se il file ha un trigger INSTEAD OF.
Campi (tutti facoltativi):
- table: tabella aperta all\'inizio; tables: voci del menu (senza: tutte).
- pageSize, limit: righe per pagina e righe caricate, per tutte le tabelle.
- where, orderBy: filtri e ordine della tabella principale, come in MYS.
- columns, fields, searchFields, busKey, editable, actions: per la tabella principale (valore semplice) o per tabella ({"nome_tabella": valore}). Senza columns le colonne vengono dal file; busKey predefinito = chiave della tabella.
- stamp: colonne scritte dal server, {"colonna": "user" | "user_name" | "now"}.
- readonly: true = nessuna modifica.', '{"pageSize": 50, "limit": 2000}', 10, 1),
('SQT', 'SQT — Lettura delle fonti', 'advanced', 'File di lettura (install/sqlite/lettura_vuoto.sqlite, _doc/arch-letture-fonti.md §10): si apre sulla vista delle proposte (v_proposte, colonne in italiano). Si modificano stato, commento, schede collegate e le correzioni di soggetto, relazione, oggetto, ruolo, quando, luogo; chi ha rivisto e quando lo scrive il server. Anche v_schede (classe, nome, descrizione, nota, Wikidata) e v_termini (decisione, voce del glossario) si modificano; le altre tabelle restano nel menu.', '{"table": "v_proposte", "pageSize": 50, "limit": 2000, "searchFields": ["soggetto", "oggetto", "citazione"], "stamp": {"v_proposte": {"rivisto_da_id": "user", "rivisto_da": "user_name", "rivisto_il": "now"}}}', 20, 1);

COMMIT;
