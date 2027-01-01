-- =============================================================================
-- 2027-01-01_utenti_richiesta_U_sospensione.sql — richiesta di passaggio a Utente (U) e sospensione
-- Database: piattaforma (Sql380631_1). _doc/arch-permessi.md §11.10, _doc/arch-sso-ospiti.md §3.5
-- =============================================================================
-- u_request_at: l'Osservatore (V) chiede di diventare Utente (U), dalla registrazione o dal Profilo.
--   Resta piena finché l'amministratore non cambia il ruolo in Users Piattaforma.
-- locked_*: l'amministratore sospende un utente (verifica di una situazione). Il ruolo e tutti i
--   permessi restano come sono: alla riattivazione torna tutto com'era. Sospeso = locked_at pieno e
--   locked_until vuoto o futuro (api/user_status.php).
-- DA ESEGUIRE PRIMA di caricare i file PHP che leggono le colonne (api/user_status.php, api/login.php…).
-- =============================================================================

ALTER TABLE `users`
  ADD COLUMN `u_request_at`  datetime     DEFAULT NULL COMMENT 'richiesta di passaggio a U (vuota = nessuna)',
  ADD COLUMN `locked_at`     datetime     DEFAULT NULL COMMENT 'sospeso da (vuota = attivo)',
  ADD COLUMN `locked_until`  datetime     DEFAULT NULL COMMENT 'fine della sospensione (vuota = finché non si riattiva)',
  ADD COLUMN `locked_by`     int          DEFAULT NULL COMMENT 'amministratore che ha sospeso',
  ADD COLUMN `locked_reason` varchar(500) COLLATE utf8mb4_unicode_ci DEFAULT NULL COMMENT 'motivo, visibile solo agli amministratori';
