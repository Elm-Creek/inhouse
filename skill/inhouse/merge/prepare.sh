#!/bin/bash
# Usage: prepare.sh <last-synced-upstream-commit> <new-upstream-commit> <folder>
# Writes one diff per changed upstream file, plus the prompt, schema and file
# lists, ready for "inhouse run". Run it from inside the fork.
set -euo pipefail
[ $# -eq 3 ] || { sed -n '2,4p' "$0"; exit 1; }
here=$(cd "$(dirname "$0")" && pwd)
base=$(git rev-parse --verify "$1^{commit}"); new=$(git rev-parse --verify "$2^{commit}")
mkdir -p "$3"; out=$(cd "$3" && pwd)
[ -z "$(ls -A "$out")" ] || { echo "$3 is not empty" >&2; exit 1; }
cd "$(git rev-parse --show-toplevel)"
case "$out/" in "$PWD"/*) ;; *) echo "The folder must be inside this repository" >&2; exit 1;; esac
rel=${out#"$PWD"/}
cp "$here/prompt.md" "$here/schema.json" "$out/"
git diff --no-renames --name-only -z "$base" "$new" | sort -z > "$out/.up"
# Compare trees, not history: squashed merges hide the real merge base.
git diff --no-renames --name-only -z "$base" HEAD | sort -z > "$out/.ours"
: > "$out/inputs.txt"; : > "$out/not-sent.txt"; : > "$out/docs-and-tests.txt"
while IFS= read -r -d '' f; do
  case "/$f" in
    */.env*|*/.npmrc|*.pem|*.key|*/pnpm-lock.yaml|*/package-lock.json|*/yarn.lock|*/database.types.ts) echo "$f" >> "$out/not-sent.txt"; continue;;
  esac
  # Skim these by name: they rarely break a fork, and were over half the files.
  case "/$f" in
    *.md|*.mdx|*.mdoc|*/__tests__/*|*.test.*|*.spec.*|*/e2e/*|*/supabase/tests/*) echo "$f" >> "$out/docs-and-tests.txt"; continue;;
  esac
  if git diff --no-renames --numstat "$base" "$new" -- ":(literal)$f" | grep -q '^-'; then echo "$f (binary)" >> "$out/not-sent.txt"; continue; fi
  mkdir -p "$out/diffs/$(dirname "$f")"
  git diff --no-renames --no-ext-diff --no-color "$base" "$new" -- ":(literal)$f" > "$out/diffs/$f.diff"
  echo "$rel/diffs/$f.diff" >> "$out/inputs.txt"
done < "$out/.up"
comm -12 <(tr '\0' '\n' < "$out/.up") <(tr '\0' '\n' < "$out/.ours") > "$out/both-changed.txt"
rm "$out/.up" "$out/.ours"
echo "$(wc -l < "$out/inputs.txt" | tr -d ' ') diffs to summarise, $(wc -l < "$out/not-sent.txt" | tr -d ' ') not sent, $(wc -l < "$out/docs-and-tests.txt" | tr -d ' ') docs and tests listed only, $(wc -l < "$out/both-changed.txt" | tr -d ' ') changed on both sides"
echo "inhouse run --prompt-file $rel/prompt.md --schema $rel/schema.json --quote evidence --inputs-from $rel/inputs.txt --out $rel/results"
