-- =============================================================================
-- ReseArch - Ordine degli oggetti e dei modelli di un oggetto - 2026-12-25
-- =============================================================================
-- Da eseguire PRIMA di caricare api/order_tools.php e i file che lo usano.
-- Si può rieseguire (le colonne si aggiungono solo se mancano; l'ordine iniziale dei
-- collegamenti si scrive solo dove è ancora tutto a 0).
--
--   objects.obj_order                     ordine dell'oggetto DENTRO il suo gruppo Tipo A /
--                                         Tipo B (trascinando le righe nella finestra
--                                         Oggetti). 0 = nessun ordine: dopo gli oggetti
--                                         ordinati, in ordine naturale di nome.
--   object_models_connections.sort_order  ordine dei modelli DENTRO un oggetto (sta sul
--                                         collegamento: lo stesso modello può avere un posto
--                                         diverso in ogni oggetto). È l'ordine con cui il
--                                         pannello riceve i modelli. Si imposta trascinando
--                                         nella finestra Collegamenti; un nuovo collegamento
--                                         va in fondo.
--
-- Ordine iniziale dei collegamenti: quello di prima (mod_id decrescente, il più recente per
-- primo), così i pannelli esistenti non cambiano.
-- =============================================================================

SET NAMES utf8mb4;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'objects' AND COLUMN_NAME = 'obj_order');
SET @s := IF(@c = 0,
  'ALTER TABLE `objects` ADD COLUMN `obj_order` int NOT NULL DEFAULT 0 AFTER `obj_type_B`',
  'SELECT 1');
PREPARE q FROM @s; EXECUTE q; DEALLOCATE PREPARE q;

SET @c := (SELECT COUNT(*) FROM information_schema.COLUMNS
           WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'object_models_connections' AND COLUMN_NAME = 'sort_order');
SET @s := IF(@c = 0,
  'ALTER TABLE `object_models_connections` ADD COLUMN `sort_order` int NOT NULL DEFAULT 0 AFTER `mod_id`',
  'SELECT 1');
PREPARE q FROM @s; EXECUTE q; DEALLOCATE PREPARE q;

-- Ordine iniziale: 1, 2, 3… per mod_id decrescente, solo negli oggetti ancora tutti a 0
UPDATE object_models_connections c
JOIN (
  SELECT id, ROW_NUMBER() OVER (PARTITION BY obj_id ORDER BY mod_id DESC) AS n
  FROM object_models_connections
  WHERE obj_id IN (SELECT obj_id FROM (
    SELECT obj_id FROM object_models_connections GROUP BY obj_id HAVING MAX(sort_order) = 0
  ) z)
) x ON x.id = c.id
SET c.sort_order = x.n;
