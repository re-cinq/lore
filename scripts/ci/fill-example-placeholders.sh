#!/usr/bin/env bash
# Writes a copy of an install example with every CHANGE-ME placeholder filled,
# so a check can render it. The charts refuse an example that still holds one.
# The filling is the same for every caller and every run: the checks compare
# renders, and two different fillings would be a difference of their own.
# The example itself is never modified.
# Usage: fill-example-placeholders.sh <example values file> <output file>
set -euo pipefail

EXAMPLE="${1:?example values file}"
OUTPUT="${2:?output file}"

if [[ ! -f "$EXAMPLE" ]]; then
  echo "[lore] no values file at ${EXAMPLE}" >&2
  exit 1
fi
if [[ "$EXAMPLE" -ef "$OUTPUT" ]]; then
  echo "[lore] refusing to fill ${EXAMPLE} in place" >&2
  exit 1
fi

sed 's/CHANGE-ME/render-check-value-0123456789abcdef/g' "$EXAMPLE" >"$OUTPUT"

if grep -q 'CHANGE-ME' "$OUTPUT"; then
  echo "[lore] ${OUTPUT} still holds a placeholder" >&2
  exit 1
fi
