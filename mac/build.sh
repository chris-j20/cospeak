#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

app="build/Cospeak.app"
contents="$app/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
swiftc -parse-as-library -module-cache-path "$PWD/.cache/swift-modules" -O -swift-version 5 \
  -target "$(uname -m)-apple-macos15.0" mac/Cospeak.swift -o "$contents/MacOS/Cospeak"

cp mac/Cospeak.icns "$contents/Resources/"
cat > "$contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleExecutable</key><string>Cospeak</string>
  <key>CFBundleIdentifier</key><string>nz.j20.cospeak.desktop</string>
  <key>CFBundleName</key><string>Cospeak</string>
  <key>CFBundleIconFile</key><string>Cospeak.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>LSMinimumSystemVersion</key><string>15.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSMicrophoneUsageDescription</key><string>Cospeak uses your microphone to record dictation.</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
  <key>WKAppBoundDomains</key><array><string>127.0.0.1</string></array>
</dict></plist>
PLIST
codesign --force --sign - "$app"
touch "$app"
printf 'Built %s/%s\n' "$PWD" "$app"
