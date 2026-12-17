#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"
preview_dir="$PWD/.walknorth-local"
mkdir -p "$preview_dir"

export PORT="${PORT:-8493}"
export APP_HOME_URL="http://127.0.0.1:$PORT"
export GRIST_HOST=127.0.0.1
export GRIST_EDITION=community
export GRIST_SINGLE_ORG=docs
export GRIST_INST_DIR="$preview_dir"
export GRIST_DATA_DIR="$preview_dir/docs"
export GRIST_RESTART_SHELL=0
export GRIST_IN_SERVICE=true
export GRIST_TELEMETRY_LEVEL=off
export GRIST_ALLOW_AUTOMATIC_VERSION_CHECKING=false
export GRIST_BACKUP_DELAY_SECS=2
export GRIST_BICDB_URL="${GRIST_BICDB_URL:-postgres://bicdb@127.0.0.1:55486/bicdb}"
export TYPEORM_TYPE="${TYPEORM_TYPE:-sqlite}"
export TYPEORM_DATABASE="${TYPEORM_DATABASE:-$preview_dir/home.sqlite3}"

export GRIST_SANDBOX_FLAVOR="${GRIST_SANDBOX_FLAVOR:-pyodide}"

exec sandbox/run.sh
