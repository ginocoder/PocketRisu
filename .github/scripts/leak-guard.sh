#!/usr/bin/env bash
# Fail a pull request when the diff introduces local paths, private data
# directories, or secret/key files.
set -euo pipefail

base_sha="${1:-}"
if [[ -z "$base_sha" ]]; then
  echo "usage: leak-guard.sh <base-sha>" >&2
  exit 2
fi

fail=0
report() {
  echo "leak-guard: $*" >&2
  fail=1
}

mapfile -t changed < <(git diff --name-only --diff-filter=ACMR "${base_sha}...HEAD")

for path in "${changed[@]}"; do
  [[ -z "$path" ]] && continue
  base="$(basename "$path")"

  case "$path" in
    save|save/*|*/save|*/save/*|.local-dev|.local-dev/*|*/.local-dev|*/.local-dev/*)
      report "blocked local data path: $path"
      ;;
  esac

  case "$base" in
    .env)
      report "blocked environment file: $path"
      ;;
    .env.*)
      if [[ "$base" != ".env.example" ]]; then
        report "blocked environment file: $path"
      fi
      ;;
    *.pem|*.key)
      report "blocked secret or key file: $path"
      ;;
  esac
done

users_prefix="/Users/"
home_prefix="/home/"

while IFS= read -r line; do
  [[ "$line" == +++* ]] && continue
  [[ "$line" == +* ]] || continue
  added="${line#+}"
  if [[ "$added" == *"$users_prefix"* || "$added" == *"$home_prefix"* ]]; then
    report "blocked local filesystem path in added content"
    printf '%s\n' "$added" >&2
  fi
done < <(git diff -U0 --diff-filter=ACMR "${base_sha}...HEAD" -- \
  ':(exclude).github/scripts/leak-guard.sh' \
  ':(exclude).github/workflows/leak-guard.yml')

if [[ "$fail" -ne 0 ]]; then
  exit 1
fi

echo "leak-guard: no blocked paths or secret files in the pull request diff"
