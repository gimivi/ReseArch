<?php
// ui/modal_ai_assistant.php
// Finestra Assistente: domande sull'uso della piattaforma, risposte dalle guide
// (api/ai_help.php action=ask + streaming api/stream/ai_job.php).
// Inclusa da ui/header.php solo con il permesso 'ai_server'.
// La cronologia resta nel browser (sessione della pagina): nulla sul server.
require_once __DIR__ . '/../api/i18n.php';
?>
<div class="modal fade" id="modalAiAssistant" tabindex="-1"
     aria-labelledby="modalAiAssistantLabel" aria-hidden="true">
  <div class="modal-dialog modal-fullscreen-md-down modal-lg modal-dialog-scrollable">
    <div class="modal-content" style="color:#212529;">

      <div class="modal-header">
        <h5 class="modal-title" id="modalAiAssistantLabel">
          <i class="bi bi-question-circle me-2" aria-hidden="true"></i><?= te('modal.ai_assistant.title') ?>
        </h5>
        <button type="button" class="btn-close" data-bs-dismiss="modal" aria-label="<?= te('common.close') ?>"></button>
      </div>

      <div class="modal-body">
        <p class="small text-muted mb-3"><?= te('modal.ai_assistant.intro') ?></p>
        <div id="aiAsstLog" class="d-flex flex-column gap-3"></div>
        <div id="aiAsstLive" class="visually-hidden" aria-live="polite"></div>
      </div>

      <div class="modal-footer d-block">
        <form id="aiAsstForm" class="d-flex gap-2 align-items-end" autocomplete="off">
          <label for="aiAsstQuestion" class="visually-hidden"><?= te('modal.ai_assistant.question') ?></label>
          <textarea id="aiAsstQuestion" class="form-control" rows="2" maxlength="2000"
                    placeholder="<?= te('modal.ai_assistant.placeholder') ?>"></textarea>
          <button type="submit" id="aiAsstSend" class="btn btn-primary"><?= te('modal.ai_assistant.send') ?></button>
          <button type="button" id="aiAsstStop" class="btn btn-outline-secondary d-none"><?= te('modal.ai_assistant.stop') ?></button>
        </form>
        <div class="d-flex justify-content-between mt-1">
          <small class="text-muted"><?= te('modal.ai_assistant.hint') ?></small>
          <button type="button" id="aiAsstClear" class="btn btn-link btn-sm p-0"><?= te('modal.ai_assistant.clear') ?></button>
        </div>
      </div>

    </div>
  </div>
</div>
<style>
  #aiAsstLog .ai-q { align-self:flex-end; max-width:85%; background:#e7f1ff; border-radius:.5rem; padding:.5rem .75rem; white-space:pre-wrap; }
  #aiAsstLog .ai-a { max-width:100%; background:#f8f9fa; border:1px solid #dee2e6; border-radius:.5rem; padding:.5rem .75rem; white-space:pre-wrap; }
  #aiAsstLog .ai-a.ai-err { background:#fff3f3; border-color:#f1aeb5; color:#842029; }
  #aiAsstLog .ai-src { font-size:.85rem; margin-top:.5rem; padding-left:1.25rem; margin-bottom:0; white-space:normal; }
</style>
<script type="module" src="js/ai-assistant.mjs"></script>
