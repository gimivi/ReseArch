<?php
// sso_register.php — creazione di un account con un account esterno (ORCID, Google, GitHub), senza
// password (_doc/arch-sso-ospiti.md §3.5). Si arriva qui da api/sso_callback.php (mode=register),
// con i dati del fornitore in $_SESSION['sso_register'] per 15 minuti. Conferma: api/sso_register.php.
if (session_status() === PHP_SESSION_NONE) {
    session_start();
}
require_once __DIR__ . '/api/i18n.php';
require_once __DIR__ . '/api/sso_lib.php';
ra_i18n_set_research(null);
$pageTitle = t('auth.sso_register.page_title');
$req = '<span aria-hidden="true"> *</span>';

$p = $_SESSION['sso_register'] ?? null;
$valid = is_array($p) && time() - (int)($p['t'] ?? 0) <= 900 && isset(RA_SSO_PROVIDERS[$p['provider'] ?? '']);
$provLabel = $valid ? RA_SSO_PROVIDERS[$p['provider']]['label'] : '';
$hasEmail = $valid && (string)$p['email'] !== '';
$h = static fn($v): string => htmlspecialchars((string)$v, ENT_QUOTES, 'UTF-8');
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars(ra_lang()) ?>">
<head>
<?php require __DIR__ . '/partials/head.php'; ?>
</head>
<body class="bg-light">
<?php require __DIR__ . '/partials/login_bg.php'; ?>

<main class="flex-grow-1 d-flex">
<div class="container d-flex align-items-center justify-content-center py-4">
    <div class="card shadow-sm position-relative" style="max-width: 480px; width: 100%;">
        <div class="card-body">

            <?php $raLangFloat = true; require __DIR__ . '/partials/lang_switch.php'; ?>

            <h1 class="text-center mb-2">
                <img src="img/Logo_Research.svg" alt="<?= te('app.name') ?>" width="128" height="128" data-braille-haptics>
            </h1>
            <h2 class="h6 text-center mb-3"><?= te('auth.sso_register.page_title') ?></h2>

<?php if (!$valid): ?>
            <div class="alert alert-warning" role="alert"><?= te('auth.sso_register.expired') ?></div>
            <div class="text-center"><a href="index.php" class="btn btn-primary"><?= te('auth.register.back_to_login') ?></a></div>
<?php else: ?>
            <p class="small d-flex align-items-center gap-2">
                <?= ra_sso_icon($p['provider'], 20) ?>
                <span><?= te('auth.sso_register.with', ['provider' => $provLabel, 'name' => $p['name'] !== '' ? $p['name'] : $p['subject']]) ?></span>
            </p>
            <p class="small text-body-secondary"><?= te('auth.sso_register.no_password', ['provider' => $provLabel]) ?></p>
            <p class="small text-body-secondary"><?= te('common.required_note') ?></p>

            <form id="ssoRegisterForm" novalidate>
                <div class="mb-3">
                    <label for="firstName" class="form-label"><?= te('user.first_name') ?></label>
                    <input type="text" class="form-control" id="firstName" name="first_name" maxlength="100" autocomplete="given-name" value="<?= $h($p['first']) ?>">
                </div>
                <div class="mb-3">
                    <label for="lastName" class="form-label"><?= te('user.last_name') ?></label>
                    <input type="text" class="form-control" id="lastName" name="last_name" maxlength="100" autocomplete="family-name" value="<?= $h($p['last']) ?>">
                </div>
                <div class="mb-3">
                    <label for="username" class="form-label"><?= te('user.username') ?></label>
                    <input type="text" class="form-control" id="username" name="user_name" maxlength="100" autocomplete="username" value="<?= $h($p['login']) ?>">
                </div>

<?php if ($hasEmail): ?>
                <div class="mb-3">
                    <label for="email" class="form-label"><?= te('user.email') ?></label>
                    <input type="email" class="form-control" id="email" value="<?= $h($p['email']) ?>" readonly aria-describedby="emailFromProvider">
                    <div id="emailFromProvider" class="form-text"><?= te('auth.sso_register.email_verified', ['provider' => $provLabel]) ?></div>
                </div>
<?php else: ?>
                <div class="mb-3">
                    <label for="email" class="form-label"><?= te('user.email') ?><?= $req ?></label>
                    <input type="email" class="form-control" id="email" name="email" required autocomplete="email" aria-describedby="emailToConfirm">
                    <div id="emailToConfirm" class="form-text"><?= te('auth.sso_register.email_confirm', ['provider' => $provLabel]) ?></div>
                </div>
                <div class="mb-3">
                    <label for="confirmEmail" class="form-label"><?= te('auth.register.confirm_email') ?><?= $req ?></label>
                    <input type="email" class="form-control" id="confirmEmail" name="confirm_email" required autocomplete="off">
                </div>
<?php endif; ?>

                <?php $raRoleMode = 'form'; require __DIR__ . '/partials/role_levels.php'; ?>

                <p class="small"><?= te('auth.sso_register.privacy') ?> <a href="privacy.php" target="_blank"><?= te('auth.sso.privacy_link') ?></a></p>

                <button type="submit" class="btn btn-primary w-100" id="registerBtn"><?= te('auth.sso_register.submit') ?></button>
                <div class="text-center mt-3">
                    <a href="researches.php"><?= te('auth.sso_register.cancel') ?></a>
                </div>
            </form>

            <div id="message" class="alert d-none mt-3" role="alert"></div>
<?php endif; ?>
        </div>
    </div>
</div>
</main>
<?php require __DIR__ . '/partials/a11y_footer.php'; ?>

<?php if ($valid): ?>
<!-- Email da confermare (ORCID): messaggio da leggere, poi si torna all'accesso -->
<div class="modal fade" id="registrationModal" tabindex="-1" aria-labelledby="registrationModalLabel"
     aria-describedby="registrationModalText" aria-hidden="true" data-bs-backdrop="static" data-bs-keyboard="false">
    <div class="modal-dialog modal-fullscreen-md-down modal-dialog-centered">
        <div class="modal-content">
            <div class="modal-header"><h2 class="modal-title h5" id="registrationModalLabel"><?= te('auth.register.success_title') ?></h2></div>
            <div class="modal-body"><p id="registrationModalText" class="mb-0"></p></div>
            <div class="modal-footer"><button type="button" class="btn btn-primary" id="registrationModalOk"><?= te('auth.register.understood') ?></button></div>
        </div>
    </div>
</div>

<script src="https://cdn.jsdelivr.net/npm/bootstrap@5.3.3/dist/js/bootstrap.bundle.min.js"
        integrity="sha384-YvpcrYf0tY3lHB60NNkmXc5s9fDVZLESaAA55NDzOxhy9GkcIdslK1eN7N6jIeHz" crossorigin="anonymous"></script>
<script>
    const form = document.getElementById('ssoRegisterForm');
    const messageDiv = document.getElementById('message');
    const registerBtn = document.getElementById('registerBtn');
    const askEmail = !!document.getElementById('confirmEmail');
    const registrationModal = new bootstrap.Modal(document.getElementById('registrationModal'));

    document.getElementById('registrationModalOk').addEventListener('click', () => { window.location.href = 'logout.php'; });

    function showMessage(type, text) {
        messageDiv.className = 'alert alert-' + type + ' mt-3';
        messageDiv.textContent = text;
    }
    function fail(text, fieldIds) {
        for (const id of fieldIds) {
            const el = document.getElementById(id);
            el.classList.add('is-invalid');
            el.setAttribute('aria-invalid', 'true');
            el.setAttribute('aria-errormessage', 'message');
        }
        showMessage('danger', text);
        if (fieldIds.length) document.getElementById(fieldIds[0]).focus();
    }
    function resetErrors() {
        messageDiv.className = 'alert d-none mt-3';
        messageDiv.textContent = '';
        for (const el of form.querySelectorAll('.is-invalid')) {
            el.classList.remove('is-invalid');
            el.removeAttribute('aria-invalid');
            el.removeAttribute('aria-errormessage');
        }
    }

    form.addEventListener('submit', async (e) => {
        e.preventDefault();
        resetErrors();
        const val = (id) => document.getElementById(id).value.trim();
        if (askEmail) {
            const empty = ['email', 'confirmEmail'].filter(id => val(id) === '');
            if (empty.length) return fail(t('validation.fill_required'), empty);
            if (!document.getElementById('email').checkValidity()) return fail(t('validation.email_invalid'), ['email']);
            if (val('email') !== val('confirmEmail')) return fail(t('validation.email_mismatch'), ['confirmEmail']);
        }
        registerBtn.disabled = true;
        registerBtn.textContent = t('auth.register.submitting');
        try {
            const response = await fetch('api/sso_register.php', { method: 'POST', body: new FormData(form), credentials: 'same-origin' });
            const text = (await response.text()).replace(/^\uFEFF/, '');
            let data = null;
            try { data = JSON.parse(text); } catch { /* risposta non JSON */ }
            if (!data) {
                showMessage('danger', response.ok ? t('errors.invalid_response') : t('errors.server_status', { status: response.status }));
                return;
            }
            if (!data.success) { showMessage('danger', data.message || t('auth.register.failed')); return; }
            if (data.redirect) { window.location.href = data.redirect; return; }
            document.getElementById('registrationModalText').textContent = data.message || t('auth.register.success');
            registrationModal.show();
        } catch (error) {
            console.error('[sso_register]', error);
            showMessage('danger', t('errors.network'));
        } finally {
            registerBtn.disabled = false;
            registerBtn.textContent = t('auth.sso_register.submit');
        }
    });
</script>
<?php endif; ?>
</body>
</html>
