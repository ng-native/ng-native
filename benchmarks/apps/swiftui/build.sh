#!/bin/sh
# Builds the SwiftUI benchmark app from scratch with swiftc, no Xcode project:
#   ./build.sh macos   -> dist/macos/Bench.app
#   ./build.sh ios     -> dist/ios/Bench.app (iOS simulator, arm64)
# Intermediates (the module cache) go in a temporary directory that is deleted on exit.
set -eu

platform="${1:-}"
here="$(cd "$(dirname "$0")" && pwd)"
bundle_id="dev.ngnative.bench.swiftui"
executable="Bench"

case "$platform" in
  macos)
    sdk="macosx"
    target="arm64-apple-macos14.0"
    app="$here/dist/macos/Bench.app"
    binary_dir="$app/Contents/MacOS"
    plist="$app/Contents/Info.plist"
    ;;
  ios)
    sdk="iphonesimulator"
    target="arm64-apple-ios17.0-simulator"
    app="$here/dist/ios/Bench.app"
    binary_dir="$app"
    plist="$app/Info.plist"
    ;;
  *)
    echo "usage: $0 macos|ios" >&2
    exit 2
    ;;
esac

work="$(mktemp -d "${TMPDIR:-/tmp}/swiftui-bench.XXXXXX")"
trap 'rm -rf "$work"' EXIT

rm -rf "$app"
mkdir -p "$binary_dir"

xcrun --sdk "$sdk" swiftc \
  -O -wmo -parse-as-library \
  -swift-version 6 \
  -target "$target" \
  -sdk "$(xcrun --show-sdk-path --sdk "$sdk")" \
  -module-name Bench \
  -module-cache-path "$work/module-cache" \
  -o "$binary_dir/$executable" \
  "$here"/Sources/*.swift

sdk_version="$(xcrun --show-sdk-version --sdk "$sdk")"

if [ "$platform" = macos ]; then
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>$executable</string>
  <key>CFBundleIdentifier</key><string>$bundle_id</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Benchmark</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>MacOSX</string></array>
  <key>DTPlatformName</key><string>macosx</string>
  <key>DTSDKName</key><string>macosx$sdk_version</string>
  <key>LSMinimumSystemVersion</key><string>14.0</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
EOF
else
  cat > "$plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key><string>en</string>
  <key>CFBundleExecutable</key><string>$executable</string>
  <key>CFBundleIdentifier</key><string>$bundle_id</string>
  <key>CFBundleInfoDictionaryVersion</key><string>6.0</string>
  <key>CFBundleName</key><string>Benchmark</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>CFBundleSupportedPlatforms</key><array><string>iPhoneSimulator</string></array>
  <key>DTPlatformName</key><string>iphonesimulator</string>
  <key>DTSDKName</key><string>iphonesimulator$sdk_version</string>
  <key>MinimumOSVersion</key><string>17.0</string>
  <key>UIDeviceFamily</key><array><integer>1</integer><integer>2</integer></array>
  <key>UILaunchScreen</key><dict/>
  <key>UIApplicationSceneManifest</key>
  <dict><key>UIApplicationSupportsMultipleScenes</key><false/></dict>
  <key>UISupportedInterfaceOrientations</key>
  <array><string>UIInterfaceOrientationPortrait</string></array>
  <key>NSAppTransportSecurity</key>
  <dict><key>NSAllowsLocalNetworking</key><true/></dict>
</dict>
</plist>
EOF
fi

plutil -lint "$plist" > /dev/null
printf 'APPL????' > "$( [ "$platform" = macos ] && echo "$app/Contents" || echo "$app" )/PkgInfo"
codesign -s - --force --timestamp=none "$app"
echo "built $app"
