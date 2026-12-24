#!/usr/bin/env bash

set -euo pipefail

if [ "$#" -lt 1 ]; then
  echo "Usage: $0 <dmg> [<dmg> ...]" >&2
  exit 2
fi

: "${APPLE_API_KEY:?APPLE_API_KEY is required}"
: "${APPLE_API_KEY_ID:?APPLE_API_KEY_ID is required}"
: "${APPLE_API_ISSUER:?APPLE_API_ISSUER is required}"
: "${CSC_KEYCHAIN:?CSC_KEYCHAIN is required}"
: "${CSC_NAME:?CSC_NAME is required}"

# Verify the embedded Agent helper before submitting the disk image.
app_path="$(find dist -maxdepth 3 -type d -name '*.app' -print -quit)"
test -n "$app_path"
expected_team_id="${CSC_NAME##*(}"
expected_team_id="${expected_team_id%)}"
test -n "$expected_team_id"
agent_file_helper="$app_path/Contents/Resources/agent-host/chatcc-file-atomic"
test -x "$agent_file_helper"
codesign --verify --strict --verbose=2 \
  -R "=anchor apple generic and certificate leaf[subject.OU] = \"$expected_team_id\"" \
  "$agent_file_helper"

identity_hash="$(
  security find-identity -v -p codesigning "$CSC_KEYCHAIN" |
    awk -F '"' -v expected="$CSC_NAME" '$2 == expected { split($1, fields, " "); print fields[2] }'
)"
if [[ ! "$identity_hash" =~ ^[0-9a-fA-F]{40}$ ]]; then
  echo "::error::Expected exactly one matching Developer ID Application identity." >&2
  exit 1
fi

for dmg in "$@"; do
  test -f "$dmg"
  codesign \
    --force \
    --sign "$identity_hash" \
    --timestamp \
    "$dmg"
  codesign --verify --verbose=2 "$dmg"
  xcrun notarytool submit "$dmg" \
    --key "$APPLE_API_KEY" \
    --key-id "$APPLE_API_KEY_ID" \
    --issuer "$APPLE_API_ISSUER" \
    --wait
  xcrun stapler staple "$dmg"
  xcrun stapler validate "$dmg"
  spctl \
    --assess \
    --type open \
    --context context:primary-signature \
    --verbose=4 \
    "$dmg"
done
