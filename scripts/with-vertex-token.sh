#!/bin/sh
# Loads the course Vertex AI settings from a private file outside the
# repository, gets a short-lived access token for the student's course Google
# account (it expires after about an hour), and runs the given command with
# NARRATION_PROVIDER=vertex. Nothing here is printed, logged, or committed.
#
# The settings file holds four lines:
#   GCLOUD_ACCOUNT=you@columbia.edu
#   GOOGLE_CLOUD_PROJECT=course-project-id
#   GOOGLE_CLOUD_LOCATION=us-central1
#   COURSE_MODEL=gemini-2.5-flash
set -eu
CONF="${INSIDER_VERTEX_FILE:-$HOME/.config/insider/vertex.env}"
if [ ! -f "$CONF" ]; then
  echo "No Vertex settings at $CONF (see the comment at the top of this script)." >&2
  exit 1
fi
set -a
. "$CONF"
set +a
: "${GCLOUD_ACCOUNT:?Set GCLOUD_ACCOUNT in $CONF}"
VERTEX_ACCESS_TOKEN="$(gcloud auth print-access-token --account="$GCLOUD_ACCOUNT")"
NARRATION_PROVIDER=vertex
export VERTEX_ACCESS_TOKEN NARRATION_PROVIDER
exec "$@"
