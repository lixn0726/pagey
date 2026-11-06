#!/usr/bin/env bash
# Build GOffice.app: bundle the frontend with esbuild, compile the Go binary,
# and assemble the .app bundle.
#
#   ./scripts/build.sh
set -euo pipefail
cd "$(dirname "$0")/.."

# --- frontend -----------------------------------------------------------
cd web
if [ ! -d node_modules ]; then
  bun install
fi
mkdir -p dist
# esbuild turns css imports (e.g. `import "./app.css"` in main.ts) into a
# sibling dist/bundle.css; index.html references bundle.js + bundle.css.
bunx esbuild src/main.ts --bundle --minify --format=esm \
  --outfile=dist/bundle.js --loader:.css=css 2>&1
# copy the entry html (and any other top-level static assets) into dist
for f in index.html style.css favicon.svg favicon.ico; do
  [ -f "$f" ] && cp "$f" dist/ || true
done
cd ..

# --- binary -------------------------------------------------------------
mkdir -p GOffice.app/Contents/MacOS GOffice.app/Contents/Resources
go build -trimpath -ldflags "-s -w" -o GOffice.app/Contents/MacOS/goffice .

# --- Info.plist ---------------------------------------------------------
cat > GOffice.app/Contents/Info.plist <<'EOF'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleName</key>
	<string>GOffice</string>
	<key>CFBundleDisplayName</key>
	<string>GOffice</string>
	<key>CFBundleIdentifier</key>
	<string>dev.goffice.app</string>
	<key>CFBundleVersion</key>
	<string>1</string>
	<key>CFBundleShortVersionString</key>
	<string>1</string>
	<key>CFBundleExecutable</key>
	<string>goffice</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>CFBundleDocumentTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeName</key>
			<string>Excel Workbook</string>
			<key>CFBundleTypeRole</key>
			<string>Editor</string>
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
			<key>LSItemContentTypes</key>
			<array>
				<string>public.comma-separated-values-text</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
EOF

# icon (optional)
if [ -f assets/icon.icns ]; then
  cp assets/icon.icns GOffice.app/Contents/Resources/icon.icns
fi

xattr -cr GOffice.app 2>/dev/null || true
echo "built: GOffice.app"
