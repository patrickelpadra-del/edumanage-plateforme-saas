#!/usr/bin/env bash
# Restaure une sauvegarde dans une NOUVELLE base. Une base existante n'est jamais écrasée.
#   PHRASE_FICHIER=/root/phrase.txt deploiement/restaurer.sh sauvegardes/edumanage-….dump.gpg edumanage_restauree
set -euo pipefail
: "${PHRASE_FICHIER:?Chemin du fichier contenant la phrase secrète de chiffrement}"
source=${1:?Fichier de sauvegarde}
cible=${2:?Nom de la nouvelle base}
[[ "$cible" =~ ^[a-z_][a-z0-9_]*$ ]] || { echo "Nom de base invalide." >&2; exit 1; }
[ -f "$source" ] || { echo "Sauvegarde introuvable : $source" >&2; exit 1; }
source=$(realpath "$source")
cd "$(dirname "$0")/.."

if [ -n "${DATABASE_ADMIN_URL:-}" ]; then
  adresse=${DATABASE_ADMIN_URL%\?*}; adresse=${adresse%/*}
  sql() { psql -v ON_ERROR_STOP=1 -qAt "$adresse/$1"; }
  charger() { pg_restore --exit-on-error --no-owner -d "$adresse/$cible"; }
else
  dc() { docker compose --env-file .env.production exec -T db "$@"; }
  sql() { dc psql -v ON_ERROR_STOP=1 -qAt -U edumanage_owner "$1"; }
  charger() { dc pg_restore --exit-on-error --no-owner -U edumanage_owner -d "$cible"; }
fi
# Le rôle applicatif n'est pas dans la sauvegarde : créé sans connexion, la migration lui donnera son mot de passe.
sql postgres <<<"DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'edumanage_app') THEN CREATE ROLE edumanage_app NOLOGIN; END IF; END \$\$;"
sql postgres <<<"CREATE DATABASE $cible;"
gpg --batch --quiet --pinentry-mode loopback --decrypt --passphrase-file "$PHRASE_FICHIER" "$source" | charger
echo "Restauré dans « $cible » :"
sql "$cible" <<<"SELECT 'écoles : ' || (SELECT count(*) FROM schools) || ', élèves : ' || (SELECT count(*) FROM students) || ', paiements : ' || (SELECT count(*) FROM payments) || ', dernière activité : ' || coalesce((SELECT max(created_at)::text FROM audit_logs), 'aucune');"
echo "Relancez les migrations, puis pointez l'application vers cette base après vérification."
