<?php
// partials/role_levels.php — livelli di fruizione Osservatore (V) e Utente (U), con la richiesta di
// passaggio a U (_doc/arch-sso-ospiti.md §3.5, _doc/arch-permessi.md §11). Incluso da register.php,
// sso_register.php e account.php.
//
// Variabili in ingresso:
//   $raRoleMode      'form'    → casella «request_u» dentro il modulo di registrazione
//                    'account' → pulsante «Invia la richiesta» (api/role_request.php), per un V nel Profilo
//   $raRoleRequestAt data della richiesta già inviata ('' = nessuna), solo per 'account'
$raRoleMode      = $raRoleMode ?? 'form';
$raRoleRequestAt = (string)($raRoleRequestAt ?? '');
?>
<fieldset class="border rounded p-2 mb-3" aria-describedby="raRoleLevelsIntro">
  <legend class="float-none w-auto px-1 h6 small fw-semibold mb-0"><?= te('roles.levels.title') ?></legend>
  <p class="small text-secondary mb-2" id="raRoleLevelsIntro"><?= te('roles.levels.intro') ?></p>
  <dl class="small mb-2">
    <dt><?= te('role.V.@') ?> (V)</dt>
    <dd class="mb-1"><?= te('roles.levels.V') ?></dd>
    <dt><?= te('role.U.@') ?> (U)</dt>
    <dd class="mb-0"><?= te('roles.levels.U') ?></dd>
  </dl>
<?php if ($raRoleMode === 'form'): ?>
  <div class="form-check">
    <input class="form-check-input" type="checkbox" id="requestU" name="request_u" value="1" aria-describedby="requestUHelp">
    <label class="form-check-label small" for="requestU"><?= te('roles.levels.request') ?></label>
  </div>
  <div id="requestUHelp" class="form-text"><?= te('roles.levels.request_help') ?></div>
<?php elseif ($raRoleRequestAt !== ''): ?>
  <div class="alert alert-info py-1 px-2 small mb-0" role="status"><?= te('roles.levels.requested', ['date' => substr($raRoleRequestAt, 0, 16)]) ?></div>
<?php else: ?>
  <button type="button" class="btn btn-sm btn-outline-primary" id="btnRequestU" aria-describedby="requestUHelp"><?= te('roles.levels.request_send') ?></button>
  <div id="requestUHelp" class="form-text"><?= te('roles.levels.request_help') ?></div>
  <div id="requestUStatus" class="small mt-1" role="status" aria-live="polite"></div>
<?php endif; ?>
</fieldset>
