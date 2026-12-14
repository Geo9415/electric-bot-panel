#!/bin/bash
# Publica un snapshot nuevo del panel en GitHub (data.json).
# Lo corre el cron del VPS cada 30 min. La credencial git vive solo en
# el VPS (~/.git-credentials, fuera de este repo): ver README.md.
set -euo pipefail
exec 9>/tmp/panel_publicar.lock
if ! flock -n 9; then echo "ya hay una publicación en curso; se omite"; exit 0; fi
cd "$(dirname "$0")"
git pull --ff-only -q

~/electric_bot/.venv/bin/python exportar_panel.py \
    --db-dir ~/electric_bot/db \
    --config-dir ~/electric_bot/config \
    --salida data.json

if git diff --quiet -- data.json; then
    echo "$(date -u +%FT%TZ) sin cambios; nada que publicar"
    exit 0
fi

git add data.json
git commit -q -m "datos: snapshot $(date -u +%FT%TZ)"
git push -q origin main
echo "$(date -u +%FT%TZ) snapshot publicado"
