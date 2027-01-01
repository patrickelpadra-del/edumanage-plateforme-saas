#!/usr/bin/env bash
# Sauvegarde chiffrée de la base. À lancer chaque nuit par cron, puis à copier HORS du serveur.
#   PHRASE_FICHIER=/root/phrase.txt deploiement/sauvegarder.sh
# Avec Docker Compose par défaut ; sans Docker, définir DATABASE_ADMIN_URL.
set -euo pipefail
umask 077
: "${PHRASE_FICHIER:?Chemin du fichier contenant la phrase secrète de chiffrement}"
[ -s "$PHRASE_FICHIER" ] || { echo "La phrase secrète est vide ou introuvable." >&2; exit 1; }
cd "$(dirname "$0")/.."
dossier=${DOSSIER:-sauvegardes}
jours=${CONSERVER_JOURS:-30}
mkdir -p "$dossier"
fichier="$dossier/edumanage-$(date -u +%Y%m%dT%H%M%SZ).dump.gpg"
trap 'rm -f "$fichier.partiel"' EXIT

extraire() {
  if [ -n "${DATABASE_ADMIN_URL:-}" ]; then pg_dump --format=custom "$DATABASE_ADMIN_URL"
  else docker compose --env-file .env.production exec -T db pg_dump --format=custom -U edumanage_owner edumanage; fi
}
extraire | gpg --batch --yes --pinentry-mode loopback --symmetric --cipher-algo AES256 --passphrase-file "$PHRASE_FICHIER" --output "$fichier.partiel"
mv "$fichier.partiel" "$fichier"
find "$dossier" -maxdepth 1 -name 'edumanage-*.dump.gpg' -mtime "+$jours" -delete
echo "Sauvegarde : $fichier ($(du -h "$fichier" | cut -f1))"
