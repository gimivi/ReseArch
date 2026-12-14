<?php
// cfg/cfg_oauth.example.php — modello: copiare in cfg/cfg_oauth.php (escluso da git) per CAMBIARE l'elenco dei client
// ammessi (_doc/arch-mcp.md §5.3). Senza cfg_oauth.php vale l'elenco predefinito di api/oauth_common.php.
// Ogni riga: [espressione regolare sull'indirizzo di ritorno (redirect_uri), fornitore mostrato nel consenso].
// Fornitore '' = programma sul computer dell'utente. Un indirizzo rifiutato finisce nel log del server
// («oauth register: redirect_uri non ammesso: …»): da lì si ricava l'indirizzo esatto da aggiungere.
return [
  'redirects' => [
    ['#^https://claude\.ai/api/mcp/auth_callback$#',                     'Anthropic (Claude)'],
    ['#^https://claude\.com/api/mcp/auth_callback$#',                    'Anthropic (Claude)'],
    ['#^https://chatgpt\.com/connector_platform_oauth_redirect$#',       'OpenAI (ChatGPT)'],
    ['#^https://chat\.openai\.com/connector_platform_oauth_redirect$#',  'OpenAI (ChatGPT)'],
    ['#^http://(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(/[^\s]*)?$#', ''],
    // App Gemini: indirizzo esatto dal log dopo la prima prova, per esempio:
    // ['#^https://esempio\.googleusercontent\.com/percorso/esatto$#',   'Google (Gemini)'],
  ],
];
