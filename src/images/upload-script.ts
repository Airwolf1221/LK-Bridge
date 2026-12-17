/**
 * The ready-made scripts that send ONE file to the single-use binary endpoint (`POST /uploads/<upload_id>`, ADR 0041):
 * standard-library Python and bash with curl. Each checks the file's length and SHA-256 against what was prepared before
 * sending anything, and puts the capability in the `Authorization: Upload` header, never in the URL. FB-072 (ADR 0149):
 * shared by `wiki_image`'s `prepare` and the LegendKeeper-era `prepare_image_upload`.
 */
import { CAPABILITY_SCHEME } from './slots.js';

export function uploadScripts(o: { url: string; token: string; sha256: string; length: number }) {
  const python = [
    '#!/usr/bin/env python3',
    '# Sends ONE file to LK-Bridge (standard library only). Usage: python3 upload.py /path/to/file',
    'import hashlib, sys, urllib.request',
    'path = sys.argv[1]',
    'data = open(path, "rb").read()',
    `if len(data) != ${o.length} or hashlib.sha256(data).hexdigest() != "${o.sha256}":`,
    '    sys.exit("This is not the file the upload was prepared for (its length or SHA-256 differs); nothing was sent.")',
    'req = urllib.request.Request(',
    `    "${o.url}",`,
    '    data=data,',
    '    method="POST",',
    `    headers={"Authorization": "${CAPABILITY_SCHEME} ${o.token}", "Content-Type": "application/octet-stream"},`,
    ')',
    'try:',
    '    with urllib.request.urlopen(req, timeout=300) as r:',
    '        print(r.read().decode())',
    'except urllib.error.HTTPError as e:',
    '    sys.exit(f"Refused: HTTP {e.code} {e.read().decode()}")',
  ].join('\n');
  const curl = [
    '#!/usr/bin/env bash',
    '# Sends ONE file to LK-Bridge. Usage: bash upload.sh /path/to/file',
    'set -euo pipefail',
    'f="${1:?give the path of the file}"',
    `[ "$(wc -c < "$f" | tr -d ' ')" = "${o.length}" ] || { echo "The file's length differs from the one prepared; nothing was sent." >&2; exit 1; }`,
    'sum=$( (sha256sum "$f" 2>/dev/null || shasum -a 256 "$f") | cut -d" " -f1)',
    `[ "$sum" = "${o.sha256}" ] || { echo "The file's SHA-256 differs from the one prepared; nothing was sent." >&2; exit 1; }`,
    `curl --fail-with-body -sS -X POST -H "Authorization: ${CAPABILITY_SCHEME} ${o.token}" \\`,
    `  -H "Content-Type: application/octet-stream" --data-binary "@$f" "${o.url}"`,
  ].join('\n');
  return { python, curl };
}
