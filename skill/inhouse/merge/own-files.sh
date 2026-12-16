#!/bin/bash
# Usage: own-files.sh <upstream-commit> <folder>
# Second pass. <folder> is the one prepare.sh made, with its results in place.
# The first run writes changes.md from those results, for you to cut down. The
# second run lists our own files, meaning those that differ from the upstream
# commit we are on: the last synced one before the merge, the new one after it.
set -euo pipefail
[ $# -eq 2 ] || { sed -n '2,6p' "$0"; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
up=$(git rev-parse --verify "$1^{commit}"); out=$(cd "$2" && pwd)
cd "$(git rev-parse --show-toplevel)"
case "$out/" in "$PWD"/*) ;; *) echo "The folder must be inside this repository" >&2; exit 1;; esac
rel=${out#"$PWD"/}
if [ ! -e "$out/changes.md" ]; then
  [ -d "$out/results" ] || { echo "No results in $2: run the first pass first" >&2; exit 1; }
  find "$out/results" -name '*.diff.json' -exec jq -r \
    'select(.importance != "low" and .effect != "") | [.importance, (input_filename | sub(".*/diffs/"; "") | sub("\\.diff\\.json$"; "")), (.effect | gsub("\\s+"; " "))] | @tsv' {} + |
    sort | awk -F'\t' '{ printf "C%d. (%s, %s) %s\n", NR, $1, $2, $3 }' > "$out/changes.md"
  echo "Wrote $(wc -l < "$out/changes.md" | tr -d ' ') changes to $rel/changes.md. Cut it down, then run this again."
  exit 0
fi
mkdir -p "$out/own"; cp "$here/own/prompt.md" "$here/own/schema.json" "$out/own/"
: > "$out/own/inputs.txt"
while IFS= read -r -d '' f; do
  case "/$f" in
    */__tests__/*|*/__test-utils__/*|*.test.*|*.spec.*|*/e2e/*|*/database.types.ts|*.d.ts) continue;;
    *.ts|*.tsx|*.js|*.jsx|*.mjs|*.cjs) echo "$f" >> "$out/own/inputs.txt";;
  esac
done < <(git diff --no-renames --name-only --diff-filter=AM -z "$up" HEAD)
echo "$(wc -l < "$out/own/inputs.txt" | tr -d ' ') of our files to check against $(grep -c '^C[0-9]' "$out/changes.md") changes"
echo "inhouse run --prompt-file $rel/own/prompt.md --schema $rel/own/schema.json --quote lines --context $rel/changes.md --inputs-from $rel/own/inputs.txt --out $rel/own/results"
