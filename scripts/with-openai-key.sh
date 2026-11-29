#!/bin/sh
# Loads OPENAI_API_KEY from a private file outside the repository, then runs
# the given command. The key is never printed, logged, or committed.
set -eu
KEY_FILE="${INSIDER_KEY_FILE:-$HOME/.config/insider/openai.env}"
if [ ! -f "$KEY_FILE" ]; then
  echo "No key file at $KEY_FILE. Put OPENAI_API_KEY=... there (chmod 600)." >&2
  exit 1
fi
set -a
. "$KEY_FILE"
set +a
exec "$@"
