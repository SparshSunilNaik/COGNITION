#!/usr/bin/env bash
# Builds COGNITION.app — a native macOS shell around the local server and web client.
# Requires: Node.js ≥ 24 at runtime, Xcode Command Line Tools (swiftc) to build. No admin rights.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="$ROOT/apps/macos/build"
APP="$OUT/COGNITION.app"
VERSION="$(node -e "import('$ROOT/apps/server/src/config.ts').then(m=>console.log(m.APP_VERSION))" 2>/dev/null || echo 0.0.0)"

cd "$ROOT"
echo "› building web client"
npm run build --silent >/dev/null
echo "› bundling server ($VERSION)"
rm -rf "$APP"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources/app"
npx esbuild apps/server/src/main.ts --bundle --platform=node --target=node24 --format=esm --log-level=warning \
  --outfile="$APP/Contents/Resources/app/server.mjs" \
  --banner:js="import { createRequire as __cognitionRequire } from 'node:module'; const require = __cognitionRequire(import.meta.url);"
cp -R apps/web/dist "$APP/Contents/Resources/app/web"
echo "› compiling native shell"
swiftc -O -swift-version 5 -o "$APP/Contents/MacOS/COGNITION" apps/macos/COGNITION.swift -framework AppKit -framework WebKit 2>&1 | grep -v "^$" || true
test -x "$APP/Contents/MacOS/COGNITION"
if [ -f apps/macos/AppIcon.icns ]; then cp apps/macos/AppIcon.icns "$APP/Contents/Resources/AppIcon.icns"; fi
cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>COGNITION</string>
  <key>CFBundleDisplayName</key><string>COGNITION</string>
  <key>CFBundleIdentifier</key><string>local.cognition.app</string>
  <key>CFBundleExecutable</key><string>COGNITION</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${VERSION}</string>
  <key>CFBundleVersion</key><string>${VERSION}</string>
  <key>CFBundleIconFile</key><string>AppIcon</string>
  <key>LSMinimumSystemVersion</key><string>13.0</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSHumanReadableCopyright</key><string>COGNITION — Beyond the model.</string>
  <key>NSMicrophoneUsageDescription</key><string>COGNITION uses the microphone only while you hold the talk button, and sends audio only to the speech service running on this computer.</string>
  <key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict></plist>
PLIST
echo "› signing (ad-hoc)"
codesign --force --deep --sign - "$APP" 2>/dev/null
echo "✓ $APP"
