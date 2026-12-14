#!/usr/bin/env bash
# Prepare the independently distributed P6 disk image on a protected macOS ARM64
# signing runner. This script does not create a tag or upload a GitHub release.
set -euo pipefail

if [[ "${GITHUB_ACTIONS:-}" != true || "${RUNNER_ENVIRONMENT:-}" != github-hosted || "$(uname -m)" != arm64 ]]; then
  echo 'Use a protected GitHub-hosted macOS ARM64 signing job.' >&2
  exit 1
fi
: "${CSC_NAME:?Developer ID Application identity is required}"
: "${FREEROUTING_NOTARY_PROFILE:?Notary profile in the isolated runner keychain is required}"
: "${FREEROUTING_SOURCE_BUNDLE:?Provide the corresponding source archive including dependency notices and build instructions}"
[[ "$CSC_NAME" == *"(H4NAWHF52C)" && -s "$FREEROUTING_SOURCE_BUNDLE" ]]
outdir=${1:?Pass an output directory}
mkdir -p "$outdir"
outdir=$(cd "$outdir" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
tag=freerouting-v2.6.0-macos-arm64
asset=freerouting-cli-2.6.0-macos-arm64.tar.gz
root=https://github.com/freerouting/freerouting
expected=3ddca95100520dcb8390e88c6b35ea0609a33e58c4c1892cc78f37f7a645ff5e
curl --fail --location --silent --show-error "$root/releases/download/v2.6.0/$asset" -o "$work/$asset"
(cd "$work" && echo "$expected  $asset" | shasum -a 256 --check)
app="$work/image/CCLink FreeRouting 2.6.0.app"
mkdir -p "$app/Contents/MacOS" "$app/Contents/Resources"
tar -xzOf "$work/$asset" freerouting-cli > "$app/Contents/MacOS/freerouting-cli"
chmod 755 "$app/Contents/MacOS/freerouting-cli"
curl -fsSL https://raw.githubusercontent.com/freerouting/freerouting/v2.6.0/LICENSE -o "$app/Contents/Resources/LICENSE"
cat > "$app/Contents/Resources/SOURCE.txt" <<NOTICE
FreeRouting 2.6.0. Copyright the FreeRouting authors and contributors.
GNU General Public License, version 3. See LICENSE and the dependency notices in the source archive.
Upstream: $root/tree/v2.6.0
Original archive: $root/releases/download/v2.6.0/$asset
Original SHA-256: $expected
CCLink signed distribution, corresponding source and build instructions:
https://github.com/AwsomeName/cclink-studio/releases/download/$tag/freerouting-2.6.0-corresponding-source.tar.gz
NOTICE
info="$app/Contents/Info.plist"
plutil -create xml1 "$info"
plutil -insert CFBundleIdentifier -string com.cclink.studio.freerouting "$info"
plutil -insert CFBundleName -string 'CCLink FreeRouting' "$info"
plutil -insert CFBundleExecutable -string freerouting-cli "$info"
plutil -insert CFBundlePackageType -string APPL "$info"
plutil -insert CFBundleShortVersionString -string 2.6.0 "$info"
plutil -insert CFBundleVersion -string 2.6.0 "$info"
plutil -insert CCLinkUpstreamSHA256 -string "$expected" "$info"
plutil -insert LSBackgroundOnly -bool YES "$info"
codesign --force --options runtime --timestamp --sign "$CSC_NAME" "$app"
ditto -c -k --keepParent "$app" "$work/notarize.zip"
notarize() {
  xcrun notarytool submit "$1" --keychain-profile "$FREEROUTING_NOTARY_PROFILE" --wait --output-format json > "$work/notary.json"
  [[ "$(plutil -extract status raw "$work/notary.json")" == Accepted ]]
}
notarize "$work/notarize.zip"
xcrun stapler staple "$app"
codesign --verify --deep --strict "$app"
spctl --assess --type execute "$app"
image="$work/cclink-freerouting-2.6.0-macos-arm64.dmg"
hdiutil create -quiet -format UDZO -srcfolder "$work/image" "$image"
codesign --timestamp --sign "$CSC_NAME" "$image"
notarize "$image"
xcrun stapler staple "$image"
xcrun stapler validate "$image"
cp "$image" "$outdir/"
cp "$FREEROUTING_SOURCE_BUNDLE" "$outdir/freerouting-2.6.0-corresponding-source.tar.gz"
(cd "$outdir" && shasum -a 256 cclink-freerouting-2.6.0-macos-arm64.dmg freerouting-2.6.0-corresponding-source.tar.gz)
