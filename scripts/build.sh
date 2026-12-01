#!/usr/bin/env bash
# Build Pagey.app: bundle the frontend with esbuild, compile the Go binary,
# and assemble the .app bundle.
#
#   ./scripts/build.sh [--universal]
set -euo pipefail
cd "$(dirname "$0")/.."

UNIVERSAL=0
for arg in "$@"; do
  case "$arg" in
    --universal) UNIVERSAL=1 ;;
    *)
      echo "unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

MIN_MACOS="13.0"
export MACOSX_DEPLOYMENT_TARGET="$MIN_MACOS"
export CGO_ENABLED=1
export CGO_CFLAGS="-mmacosx-version-min=${MIN_MACOS}"
export CGO_CXXFLAGS="-mmacosx-version-min=${MIN_MACOS}"
export CGO_LDFLAGS="-mmacosx-version-min=${MIN_MACOS}"

# --- frontend -----------------------------------------------------------
cd web
if [ ! -d node_modules ]; then
  bun install
fi
mkdir -p dist
# esbuild turns css imports (e.g. `import "./app.css"` in main.ts) into a
# sibling dist/bundle.css; index.html references bundle.js + bundle.css.
bunx esbuild src/main.ts --bundle --minify --format=esm --target=safari16 \
  --outfile=dist/bundle.js --loader:.css=css 2>&1
# copy the entry html (and any other top-level static assets) into dist
for f in index.html style.css favicon.svg favicon.ico; do
  [ -f "$f" ] && cp "$f" dist/ || true
done
if [ ! -f node_modules/mermaid/dist/mermaid.min.js ]; then
  echo "missing node_modules/mermaid/dist/mermaid.min.js" >&2
  exit 1
fi
cp node_modules/mermaid/dist/mermaid.min.js dist/mermaid.min.js
cd ..

# --- binary -------------------------------------------------------------
if [ -d GOffice.app ]; then
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u GOffice.app 2>/dev/null || true
  rm -rf GOffice.app
fi

TMP_BUILD=""
cleanup() {
  if [ -n "$TMP_BUILD" ] && [ -d "$TMP_BUILD" ]; then
    rm -rf "$TMP_BUILD"
  fi
}
trap cleanup EXIT

mkdir -p Pagey.app/Contents/MacOS Pagey.app/Contents/Resources
rm -f Pagey.app/Contents/MacOS/pagey
if [ "$UNIVERSAL" -eq 1 ]; then
  TMP_BUILD="$(mktemp -d)"
  GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags "-s -w" -o "$TMP_BUILD/pagey-arm64" .
  GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags "-s -w" -o "$TMP_BUILD/pagey-amd64" .
  lipo -create -output Pagey.app/Contents/MacOS/pagey "$TMP_BUILD/pagey-arm64" "$TMP_BUILD/pagey-amd64"
else
  go build -trimpath -ldflags "-s -w" -o Pagey.app/Contents/MacOS/pagey .
fi

# --- Info.plist ---------------------------------------------------------
# Unified Pagey bundle identifiers (dev.pagey.*).
cat > Pagey.app/Contents/Info.plist <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>Pagey</string>
	<key>CFBundleDisplayName</key>
	<string>Pagey</string>
	<key>CFBundleIdentifier</key>
	<string>dev.pagey.app</string>
	<key>CFBundleVersion</key>
	<string>3</string>
	<key>CFBundleShortVersionString</key>
	<string>0.2.1</string>
	<key>CFBundleExecutable</key>
	<string>pagey</string>
	<key>CFBundleIconFile</key>
	<string>icon</string>
	<key>NSDockTilePlugIn</key>
	<string>DockTilePlugin.plugin</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeRole</key>
			<string>Viewer</string>
			<key>CFBundleURLName</key>
			<string>dev.pagey.app.url</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>pagey</string>
			</array>
		</dict>
	</array>
	<key>CFBundleDocumentTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Excel Workbook</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>org.openxmlformats.spreadsheetml.sheet</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Word Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>org.openxmlformats.wordprocessingml.document</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>CSV Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.comma-separated-values-text</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Markdown Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>net.daringfireball.markdown</string>
			</array>
			<key>CFBundleTypeExtensions</key>
			<array>
				<string>md</string>
				<string>markdown</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>YAML Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.yaml</string>
			</array>
			<key>CFBundleTypeExtensions</key>
			<array>
				<string>yaml</string>
				<string>yml</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>JSON Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.json</string>
			</array>
			<key>CFBundleTypeExtensions</key>
			<array>
				<string>json</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>JSON Lines Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>dev.pagey.jsonl</string>
			</array>
			<key>CFBundleTypeExtensions</key>
			<array>
				<string>jsonl</string>
				<string>ndjson</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>XML Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.xml</string>
			</array>
			<key>CFBundleTypeExtensions</key>
			<array>
				<string>xml</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>SQL Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>dev.pagey.sql</string>
			</array>
			<key>CFBundleTypeExtensions</key>
			<array>
				<string>sql</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Plain Text Document</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.plain-text</string>
			</array>
			<key>CFBundleTypeExtensions</key>
			<array>
				<string>txt</string>
			</array>
		</dict>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Folder</string>
			<key>CFBundleTypeRole</key>
			<string>Viewer</string>
			<key>LSHandlerRank</key>
			<string>Alternate</string>
			<key>LSItemContentTypes</key>
			<array>
				<string>public.folder</string>
			</array>
		</dict>
	</array>
	<key>UTImportedTypeDeclarations</key>
	<array>
		<dict>
			<key>UTTypeIdentifier</key>
			<string>net.daringfireball.markdown</string>
			<key>UTTypeDescription</key>
			<string>Markdown Document</string>
			<key>UTTypeConformsTo</key>
			<array>
				<string>public.plain-text</string>
			</array>
			<key>UTTypeTagSpecification</key>
			<dict>
				<key>public.filename-extension</key>
				<array>
					<string>md</string>
					<string>markdown</string>
				</array>
				<key>public.mime-type</key>
				<string>text/markdown</string>
			</dict>
		</dict>
		<dict>
			<key>UTTypeIdentifier</key>
			<string>public.yaml</string>
			<key>UTTypeDescription</key>
			<string>YAML Document</string>
			<key>UTTypeConformsTo</key>
			<array>
				<string>public.plain-text</string>
			</array>
			<key>UTTypeTagSpecification</key>
			<dict>
				<key>public.filename-extension</key>
				<array>
					<string>yaml</string>
					<string>yml</string>
				</array>
				<key>public.mime-type</key>
				<string>application/yaml</string>
			</dict>
		</dict>
		<dict>
			<key>UTTypeIdentifier</key>
			<string>dev.pagey.sql</string>
			<key>UTTypeDescription</key>
			<string>SQL Document</string>
			<key>UTTypeConformsTo</key>
			<array>
				<string>public.plain-text</string>
			</array>
			<key>UTTypeTagSpecification</key>
			<dict>
				<key>public.filename-extension</key>
				<array>
					<string>sql</string>
				</array>
				<key>public.mime-type</key>
				<string>application/sql</string>
			</dict>
		</dict>
		<dict>
			<key>UTTypeIdentifier</key>
			<string>dev.pagey.jsonl</string>
			<key>UTTypeDescription</key>
			<string>JSON Lines Document</string>
			<key>UTTypeConformsTo</key>
			<array>
				<string>public.plain-text</string>
			</array>
			<key>UTTypeTagSpecification</key>
			<dict>
				<key>public.filename-extension</key>
				<array>
					<string>jsonl</string>
					<string>ndjson</string>
				</array>
				<key>public.mime-type</key>
				<string>application/x-ndjson</string>
			</dict>
		</dict>
	</array>
</dict>
</plist>
EOF

# icon (optional)
if [ -f assets/icon.icns ]; then
  cp assets/icon.icns Pagey.app/Contents/Resources/icon.icns
fi

# Dock tile plugin so the die-cut icon persists after Pagey quits
PLUGIN_DIR="Pagey.app/Contents/PlugIns/DockTilePlugin.plugin"
mkdir -p "$PLUGIN_DIR/Contents/MacOS"
DOCKTILE_ARCH_FLAGS=()
if [ "$UNIVERSAL" -eq 1 ]; then
  DOCKTILE_ARCH_FLAGS=(-arch arm64 -arch x86_64)
fi
clang -bundle -fobjc-arc ${DOCKTILE_ARCH_FLAGS[@]+"${DOCKTILE_ARCH_FLAGS[@]}"} -mmacosx-version-min="${MIN_MACOS}" -framework Cocoa \
  macos/docktile/docktile.m -o "$PLUGIN_DIR/Contents/MacOS/DockTilePlugin"
cat > "$PLUGIN_DIR/Contents/Info.plist" <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleDevelopmentRegion</key>
	<string>en</string>
	<key>CFBundleDisplayName</key>
	<string>Pagey Dock Tile Plugin</string>
	<key>CFBundleExecutable</key>
	<string>DockTilePlugin</string>
	<key>CFBundleIdentifier</key>
	<string>dev.pagey.app.docktile</string>
	<key>CFBundleInfoDictionaryVersion</key>
	<string>6.0</string>
	<key>CFBundleName</key>
	<string>DockTilePlugin</string>
	<key>CFBundlePackageType</key>
	<string>BNDL</string>
	<key>CFBundleShortVersionString</key>
	<string>0.2.1</string>
	<key>CFBundleVersion</key>
	<string>3</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
	<key>NSPrincipalClass</key>
	<string>PageyDockTilePlugin</string>
</dict>
</plist>
EOF

xattr -cr Pagey.app 2>/dev/null || true
codesign --force --sign - "$PLUGIN_DIR"
codesign --force --sign - Pagey.app
touch Pagey.app Pagey.app/Contents/Info.plist
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f Pagey.app 2>/dev/null || true
echo "built: Pagey.app"
