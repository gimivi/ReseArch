#!/bin/bash
# =============================================================================
# installa-admin.sh — permette al worker di ReseArch di aggiornare Ollama e riavviare ComfyUI (Linux)
# =============================================================================
# Facoltativo: lo lancia il proprietario della macchina, una volta, a mano, con sudo, dalla cartella
# del worker. Installa research-admin in /usr/local/lib/research/ (di root) e la regola
# /etc/sudoers.d/research-worker, che permette all'utente del worker SOLO i comandi di research-admin
# (check, ollama-update [versione], comfyui-restart). Il worker se ne accorge da solo e da AI tools →
# Server compaiono «Aggiorna Ollama» e «Riavvia ComfyUI».
#
#   sudo bash installa-admin.sh <utente del worker> [--comfyui-service <nome>]
#   sudo bash installa-admin.sh --togli            (toglie script e regola: si torna a fare tutto a mano)
#
# L'utente del worker:  systemctl show -p User ai-worker
# _doc/arch-server-ai-spark.md §19.12
# =============================================================================
set -euo pipefail
DIR=/usr/local/lib/research
DEST="$DIR/research-admin"
RULE=/etc/sudoers.d/research-worker

[ "$(id -u)" = 0 ] || { echo "Va lanciato con sudo." >&2; exit 1; }

if [ "${1:-}" = "--togli" ]; then
  rm -f "$RULE" "$DEST"
  rmdir "$DIR" 2>/dev/null || true
  echo "Tolti $DEST e $RULE: aggiornare Ollama e riavviare ComfyUI si fa di nuovo a mano."
  exit 0
fi

UTENTE="${1:-}"
[ -n "$UTENTE" ] || { echo "Uso: sudo bash $0 <utente del worker> [--comfyui-service <nome>]   (utente: systemctl show -p User ai-worker)" >&2; exit 1; }
id "$UTENTE" >/dev/null 2>&1 || { echo "Utente $UTENTE inesistente." >&2; exit 1; }
[ "$UTENTE" != "root" ] || { echo "Il worker non deve girare come root." >&2; exit 1; }

SERVIZIO="comfyui"
if [ "${2:-}" = "--comfyui-service" ]; then SERVIZIO="${3:-}"; fi
[[ "$SERVIZIO" =~ ^[A-Za-z0-9@._-]{1,64}$ ]] || { echo "Nome del servizio di ComfyUI non valido: $SERVIZIO" >&2; exit 1; }

install -d -o root -g root -m 755 "$DIR"
install -o root -g root -m 755 "$(dirname "$(readlink -f "$0")")/research-admin" "$DEST"
sed -i "s/^COMFY_SERVICE=.*/COMFY_SERVICE=\"$SERVIZIO\"          # scritto da installa-admin.sh/" "$DEST"

tmp="$(mktemp)"
trap 'rm -f "$tmp"' EXIT
cat > "$tmp" <<REGOLA
# ReseArch (installa-admin.sh, $(date +%F)): l'utente del worker può eseguire come root solo research-admin
$UTENTE ALL=(root) NOPASSWD: $DEST check, $DEST ollama-update, $DEST ollama-update *, $DEST comfyui-restart
REGOLA
visudo -cf "$tmp" >/dev/null
install -o root -g root -m 440 "$tmp" "$RULE"

echo "Installati $DEST (servizio di ComfyUI: $SERVIZIO) e $RULE."
echo "Prova:  sudo -u $UTENTE sudo -n $DEST check   → ok"
echo "Il worker se ne accorge entro 5 minuti (o subito dopo un riavvio)."
