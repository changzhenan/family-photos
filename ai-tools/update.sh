#!/bin/sh
# Run from any directory. The scheduler supplies the secret and prevents overlap.
set -eu
umask 077
cd "$(dirname "$0")"
: "${ALBUM_APP_PASSWORD:?Set an application password in the scheduler environment}"
if [ "$#" -eq 0 ]; then set -- semantic duplicates; fi
for job in "$@"; do
  case "$job" in
    semantic|duplicates|ocr|rules|classify|faces) .venv/bin/python album.py "$job" ;;
    *) echo "Unknown index task" >&2; exit 2 ;;
  esac
done
