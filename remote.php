<?php
// =============================================================================
// remote.php — il cellulare come telecomando di un pannello (_doc/arch-iot-dispositivi.md §13)
// =============================================================================
// Si apre inquadrando il QR code mostrato da un pannello (menu di destra → "Cellulare come
// telecomando"): remote.php?k=<codice>. Chiede di entrare con il proprio account ReseArch
// (password o SSO); poi legge giroscopio e bussola e li manda DIRETTAMENTE al pannello (WebRTC).
// Codice: js/remote-pad.mjs; protocollo: app/shared/remote-proto.mjs; abbinamento: api/remote_pair.php.
// =============================================================================
if (session_status() === PHP_SESSION_NONE) {
    session_start();
}
header('Cache-Control: no-store');
header('Referrer-Policy: no-referrer');   // il codice è nell'indirizzo: non deve uscire verso altri siti

require_once __DIR__ . '/api/i18n.php';
ra_i18n_set_research(null);
require_once __DIR__ . '/api/visibility.php';
require_once __DIR__ . '/api/sso_lib.php';

$k = (string)($_GET['k'] ?? '');
if (!preg_match('/^[0-9a-f]{64}$/', $k)) $k = '';

$user   = $_SESSION['user'] ?? null;
$logged = ra_session_user_ok($user);
// dopo l'accesso con un account esterno si torna qui (api/sso_callback.php)
if (!$logged && $k !== '') $_SESSION['ra_after_login'] = 'remote.php?k=' . $k;

$ssoProviders = $logged ? [] : ra_sso_enabled();
$pageTitle = t('remote.page.title');
$userName = $logged ? trim(($user['first_name'] ?? '') . ' ' . ($user['last_name'] ?? '')) : '';
?>
<!DOCTYPE html>
<html lang="<?= htmlspecialchars(ra_lang()) ?>" data-theme="a" data-hand="right">
<head>
<?php require __DIR__ . '/partials/head.php'; ?>
    <meta name="theme-color" content="#0B0C0E">
    <!-- tema e mano scelti sul telefono (localStorage), prima del disegno: niente lampo del tema sbagliato -->
    <script>
        (() => {
            try {
                const th = localStorage.getItem('raRemoteTheme'), hd = localStorage.getItem('raRemoteHand');
                if (['a', 'b', 'c'].includes(th)) document.documentElement.dataset.theme = th;
                if (['right', 'left'].includes(hd)) document.documentElement.dataset.hand = hd;
            } catch { /* localStorage non disponibile */ }
        })();
    </script>
    <link href="https://cdn.jsdelivr.net/npm/bootstrap-icons@1.11.3/font/bootstrap-icons.css" rel="stylesheet">
    <link href="css/remote-pad.css" rel="stylesheet">
</head>
<body class="rp-body">

<?php if ($k === '' || !$logged): ?>
<main class="rp-entry">
    <div class="rp-card">
        <h1 class="rp-entry-title">
            <img src="img/Logo_Research.svg" alt="" width="72" height="72">
            <span><?= te('remote.page.title') ?></span>
        </h1>
<?php if ($k === ''): ?>
        <p class="rp-muted mb-0"><?= te('remote.page.no_code') ?></p>
<?php else: ?>
        <!-- Accesso: lo stesso account di ReseArch usato sul computer -->
        <p class="rp-muted"><?= te('remote.page.login_help') ?></p>
        <form id="rpLogin" class="mb-3">
            <div class="mb-3">
                <label for="username" class="form-label"><?= te('auth.login.username') ?></label>
                <input type="text" class="form-control" id="username" name="username" required autocomplete="username">
            </div>
            <div class="mb-3">
                <label for="password" class="form-label"><?= te('user.password') ?></label>
                <input type="password" class="form-control" id="password" name="password" required autocomplete="current-password">
            </div>
            <button type="submit" class="rp-b rp-b--act w-100" id="rpLoginBtn"><?= te('auth.login.submit') ?></button>
            <div id="rpLoginMsg" class="alert d-none mt-3 mb-0" role="alert"></div>
        </form>
        <?php if ($ssoProviders): ?>
        <div class="d-flex flex-wrap gap-2" role="group" aria-label="<?= te('auth.sso.title') ?>">
            <?php foreach ($ssoProviders as $pKey => $pLabel): ?>
                <a class="rp-b flex-fill d-inline-flex align-items-center justify-content-center gap-2"
                   href="api/sso_start.php?provider=<?= htmlspecialchars($pKey) ?>"
                   aria-label="<?= te('auth.sso.with', ['provider' => $pLabel]) ?>">
                    <?= ra_sso_icon($pKey) ?><span><?= htmlspecialchars($pLabel) ?></span>
                </a>
            <?php endforeach; ?>
        </div>
        <?php endif; ?>
    <script>
        document.getElementById('rpLogin').addEventListener('submit', async (e) => {
            e.preventDefault();
            const btn = document.getElementById('rpLoginBtn');
            const msg = document.getElementById('rpLoginMsg');
            btn.disabled = true;
            msg.className = 'alert d-none mt-3 mb-0';
            try {
                const res = await fetch('api/login.php', { method: 'POST', body: new FormData(e.target) });
                const data = JSON.parse((await res.text()).replace(/^﻿/, ''));
                if (data.success) { location.reload(); return; }
                msg.className = 'alert alert-danger mt-3 mb-0';
                msg.textContent = data.message || t('auth.login.bad_credentials');
            } catch {
                msg.className = 'alert alert-danger mt-3 mb-0';
                msg.textContent = t('errors.network');
            } finally {
                btn.disabled = false;
            }
        });
    </script>
<?php endif; ?>
    </div>
</main>

<?php else: ?>
<main id="rpApp" class="rp-app" data-tab="move">
    <h1 class="visually-hidden"><?= te('remote.page.title') ?></h1>

    <!-- testata: pannello comandato, schermo intero, impostazioni -->
    <div class="rp-head">
        <label for="rpPanel" class="visually-hidden"><?= te('remote.page.panel') ?></label>
        <select id="rpPanel" class="rp-select" disabled><option id="rpLabel" value="">…</option></select>
        <button type="button" id="rpFull" class="rp-b rp-icon d-none" aria-pressed="false" aria-label="<?= te('remote.pad.fullscreen') ?>" title="<?= te('remote.pad.fullscreen') ?>"><i class="bi bi-arrows-fullscreen" aria-hidden="true"></i></button>
        <button type="button" id="rpGear" class="rp-b rp-icon" aria-haspopup="dialog" aria-controls="rpSettings" aria-label="<?= te('remote.set.title') ?>" title="<?= te('remote.set.title') ?>"><i class="bi bi-gear" aria-hidden="true"></i></button>
    </div>

    <!-- stato: collegamento, ricerca › WP, ritardo, bussola (tema C: pannello dati) -->
    <div class="rp-stat">
        <span id="rpDot" class="rp-dot" data-state="idle" aria-hidden="true"></span>
        <span id="rpWhere" class="rp-where"></span>
        <span id="rpRtt" class="rp-rtt"></span>
        <svg class="rp-compass" viewBox="0 0 100 100" aria-hidden="true">
            <circle cx="50" cy="50" r="45" fill="none" stroke="currentColor" stroke-width="6" opacity=".35"/>
            <g id="rpNeedle"><path d="M50 12l11 38H39z" class="rp-needle"/></g>
            <circle id="rpBubble" cx="50" cy="50" r="7" class="rp-bubble"/>
        </svg>
    </div>
    <dl class="rp-data" aria-label="<?= te('remote.pad.data') ?>">
        <div><dt>LINK</dt><dd id="rpRtt2">—</dd></div>
        <div><dt>HDG</dt><dd id="rpHeading">—</dd></div>
        <div><dt>TILT</dt><dd id="rpTilt">—</dd></div>
    </dl>
    <p id="rpStatus" class="rp-msg" role="status" aria-live="polite"><?= te('remote.pad.ready') ?></p>

    <div class="rp-panel">
        <button type="button" id="rpConnect" class="rp-b rp-b--act rp-big w-100"><?= te('remote.pad.connect') ?></button>
    </div>

    <section id="rpPad" class="d-none rp-contents" aria-label="<?= te('remote.page.title') ?>">
        <div class="rp-tabs" role="tablist" aria-label="<?= te('remote.page.title') ?>">
            <button type="button" class="active" role="tab" data-tab="move" aria-selected="true" aria-controls="rpTabMove" id="rpTabBtnMove"><?= te('remote.tab.move') ?></button>
            <button type="button" role="tab" data-tab="pointer" aria-selected="false" aria-controls="rpTabPointer" id="rpTabBtnPointer"><?= te('remote.tab.pointer') ?></button>
            <button type="button" role="tab" data-tab="menu" aria-selected="false" aria-controls="rpTabMenu" id="rpTabBtnMenu"><?= te('remote.tab.menu') ?></button>
        </div>
        <p id="rpMenuOnly" class="rp-note d-none" role="note"><?= te('remote.pad.menu_only') ?></p>

        <!-- scheda Muovi: i blocchi stanno direttamente nella griglia della pagina -->
        <div id="rpTabMove" class="rp-contents" role="tabpanel" aria-labelledby="rpTabBtnMove">
            <div class="rp-joywrap">
                <div id="rpJoy" class="rp-joy rp-touch" role="img" aria-label="<?= te('remote.pad.joy') ?>">
                    <span class="rp-tick rp-tick--n" aria-hidden="true"></span><span class="rp-tick rp-tick--s" aria-hidden="true"></span>
                    <span class="rp-tick rp-tick--w" aria-hidden="true"></span><span class="rp-tick rp-tick--e" aria-hidden="true"></span>
                    <div class="rp-knob" id="rpJoyKnob"></div>
                </div>
            </div>
            <div id="rpZoom" class="rp-zoom rp-touch" role="img" aria-label="<?= te('remote.pad.zoom') ?>">
                <span class="rp-zoom-l" aria-hidden="true">+</span><span class="rp-zoom-l" aria-hidden="true">−</span><div class="rp-knob rp-knob--z" id="rpZoomKnob"></div>
            </div>
            <div class="rp-ud">
                <button type="button" id="rpUp" class="rp-b rp-touch"><i class="bi bi-arrow-up" aria-hidden="true"></i><span><?= te('remote.pad.up_s') ?></span></button>
                <button type="button" id="rpDown" class="rp-b rp-touch"><i class="bi bi-arrow-down" aria-hidden="true"></i><span><?= te('remote.pad.down_s') ?></span></button>
            </div>
            <div class="rp-views">
                <button type="button" id="rpPrev" class="rp-b rp-icon" aria-label="<?= te('remote.pad.view_prev') ?>"><i class="bi bi-chevron-left" aria-hidden="true"></i></button>
                <button type="button" id="rpFit" class="rp-b"><?= te('remote.pad.fit') ?></button>
                <button type="button" id="rpNext" class="rp-b rp-icon" aria-label="<?= te('remote.pad.view_next') ?>"><i class="bi bi-chevron-right" aria-hidden="true"></i></button>
            </div>
            <div class="rp-fk" role="group" aria-label="<?= te('remote.pad.fkeys') ?>">
                <?php foreach (['F1', 'F2', 'F3', 'F4'] as $i => $f): ?>
                <button type="button" class="rp-b rp-b--ghost rp-touch" data-fkey="<?= $i ?>"><?= $f ?></button>
                <?php endforeach; ?>
            </div>
        </div>

        <!-- scheda Puntatore: laser (giroscopio) e touchpad, tasti -->
        <div id="rpTabPointer" class="rp-panel rp-pointer d-none" role="tabpanel" aria-labelledby="rpTabBtnPointer">
            <div id="rpTouch" class="rp-tpad rp-touch" role="img" aria-label="<?= te('remote.ptr.touchpad') ?>"><span><?= te('remote.ptr.touchpad') ?></span></div>
            <div class="rp-pbtns">
                <button type="button" id="rpLaser" class="rp-b rp-b--act rp-wide" aria-pressed="true"><?= te('remote.ptr.laser_on') ?></button>
                <button type="button" id="rpMouseL" class="rp-b rp-big rp-touch"><?= te('remote.ptr.left') ?></button>
                <button type="button" id="rpMouseR" class="rp-b rp-big rp-touch"><?= te('remote.ptr.right') ?></button>
                <button type="button" id="rpDbl" class="rp-b"><?= te('remote.ptr.dbl') ?></button>
                <button type="button" id="rpShift" class="rp-b" aria-pressed="false">Shift</button>
            </div>
        </div>

        <!-- scheda Menu: ricerca › WP › configurazioni, toolbar e menu del pannello -->
        <div id="rpTabMenu" class="rp-panel rp-menu d-none" role="tabpanel" aria-labelledby="rpTabBtnMenu">
            <div id="rpMenuGroups" class="rp-chips" role="group" aria-label="<?= te('remote.tab.menu') ?>"></div>
            <div id="rpMenuList" class="list-group rp-menu-list"></div>
            <div class="rp-nav" role="group" aria-label="<?= te('remote.menu.nav') ?>">
                <button type="button" class="rp-b rp-icon" data-nav="up" aria-label="<?= te('remote.menu.up') ?>"><i class="bi bi-chevron-up" aria-hidden="true"></i></button>
                <button type="button" class="rp-b rp-icon" data-nav="down" aria-label="<?= te('remote.menu.down') ?>"><i class="bi bi-chevron-down" aria-hidden="true"></i></button>
                <button type="button" class="rp-b rp-b--act" data-nav="enter"><?= te('remote.menu.enter') ?></button>
                <button type="button" class="rp-b" data-nav="esc">Esc</button>
            </div>
        </div>

        <div class="rp-fill" aria-hidden="true"></div>

        <!-- in basso: cosa muove il cellulare + Zero -->
        <div class="rp-mz">
            <fieldset id="rpModeBox" class="rp-seg">
                <legend class="visually-hidden"><?= te('remote.pad.moves') ?></legend>
                <input type="radio" class="visually-hidden" name="rpMoveMode" id="rpModeView" value="view" checked>
                <label for="rpModeView"><?= te('remote.mode.view_s') ?></label>
                <input type="radio" class="visually-hidden" name="rpMoveMode" id="rpModeModel" value="model">
                <label for="rpModeModel"><?= te('remote.mode.model_s') ?></label>
            </fieldset>
            <button type="button" id="rpZero" class="rp-b rp-zero"><?= te('remote.dlg.zero') ?></button>
        </div>

        <!-- Attivo/pausa + Scollega -->
        <div class="rp-act">
            <button type="button" id="rpActive" class="rp-b rp-b--act rp-big" aria-pressed="true"><?= te('remote.pad.active') ?></button>
            <button type="button" id="rpClose" class="rp-b rp-b--danger rp-big rp-icon" aria-label="<?= te('remote.dlg.disconnect') ?>" title="<?= te('remote.dlg.disconnect') ?>"><i class="bi bi-power" aria-hidden="true"></i></button>
        </div>
        <p class="rp-info" id="rpInfo"></p>
    </section>

    <!-- impostazioni: tema, mano, aiuto -->
    <div id="rpSettings" class="rp-sheet" role="dialog" aria-modal="true" aria-labelledby="rpSetTitle" hidden>
        <div class="rp-sheet-box">
            <div class="d-flex align-items-center justify-content-between mb-2">
                <h2 id="rpSetTitle" class="rp-sheet-title"><?= te('remote.set.title') ?></h2>
                <button type="button" id="rpSetClose" class="rp-b rp-icon" aria-label="<?= te('common.close') ?>"><i class="bi bi-x-lg" aria-hidden="true"></i></button>
            </div>
            <fieldset class="mb-3">
                <legend class="rp-sheet-legend"><?= te('remote.set.theme') ?></legend>
                <div class="rp-seg rp-seg--3">
                    <input type="radio" class="visually-hidden" name="rpTheme" id="rpThemeA" value="a"><label for="rpThemeA"><?= te('remote.set.theme_a') ?></label>
                    <input type="radio" class="visually-hidden" name="rpTheme" id="rpThemeB" value="b"><label for="rpThemeB"><?= te('remote.set.theme_b') ?></label>
                    <input type="radio" class="visually-hidden" name="rpTheme" id="rpThemeC" value="c"><label for="rpThemeC"><?= te('remote.set.theme_c') ?></label>
                </div>
            </fieldset>
            <fieldset class="mb-3">
                <legend class="rp-sheet-legend"><?= te('remote.set.hand') ?></legend>
                <div class="rp-seg">
                    <input type="radio" class="visually-hidden" name="rpHand" id="rpHandR" value="right"><label for="rpHandR"><?= te('remote.set.hand_right') ?></label>
                    <input type="radio" class="visually-hidden" name="rpHand" id="rpHandL" value="left"><label for="rpHandL"><?= te('remote.set.hand_left') ?></label>
                </div>
                <p class="rp-muted small mt-1 mb-0"><?= te('remote.set.hand_help') ?></p>
            </fieldset>
            <p class="rp-muted small mb-1"><?= te('remote.page.user', ['name' => $userName !== '' ? $userName : ($user['email'] ?? '')]) ?></p>
            <details class="rp-help">
                <summary><?= te('remote.set.help') ?></summary>
                <p><?= te('remote.pad.help') ?></p>
                <p><?= te('remote.pad.help_pad') ?></p>
                <p><?= te('remote.ptr.help') ?></p>
                <p class="mb-0"><?= te('remote.menu.help') ?></p>
            </details>
        </div>
    </div>

    <script type="module" src="js/remote-pad.mjs" data-k="<?= htmlspecialchars($k) ?>" id="rpScript"></script>
</main>
<?php endif; ?>

</body>
</html>
