#!/bin/sh
# Like with-vertex-token.sh, but signs in with the service-account key that the
# deployed server uses (GOOGLE_SERVICE_ACCOUNT_JSON), so tokens renew
# themselves instead of expiring after an hour. Reads the course settings and
# the key from private files outside the repository. Nothing here is printed,
# logged, or committed.
set -eu
CONF="${INSIDER_VERTEX_FILE:-$HOME/.config/insider/vertex.env}"
KEY="${INSIDER_VERTEX_SA_FILE:-$HOME/.config/insider/vertex-sa.json}"
if [ ! -f "$CONF" ]; then
  echo "No Vertex settings at $CONF (see with-vertex-token.sh)." >&2
  exit 1
fi
if [ ! -f "$KEY" ]; then
  echo "No service-account key at $KEY (see docs/release.md)." >&2
  exit 1
fi
set -a
. "$CONF"
set +a
GOOGLE_SERVICE_ACCOUNT_JSON="$(cat "$KEY")"
NARRATION_PROVIDER=vertex
unset VERTEX_ACCESS_TOKEN GCLOUD_ACCOUNT
export GOOGLE_SERVICE_ACCOUNT_JSON NARRATION_PROVIDER
exec "$@"
