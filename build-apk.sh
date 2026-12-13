#!/data/data/com.termux/files/usr/bin/bash
set -e
cd "$(dirname "$0")"
GRADLE=/data/data/com.termux/files/home/.gradle/wrapper/dists/gradle-8.9-bin/90cnw93cvbtalezasaz0blq0a/gradle-8.9/bin/gradle
"$GRADLE" assembleDebug "$@"
APK="app/build/outputs/apk/debug/app-debug.apk"
VER=$(python3 -c 'import json;print(json.load(open("app/build/outputs/apk/debug/output-metadata.json"))["elements"][0]["versionName"])')
OUT="/storage/emulated/0/.aaaaa StonicX "
mkdir -p "$OUT"
cp "$APK" "$OUT/StonicX-latest.apk"
cp "$APK" "$OUT/StonicX-$VER.apk"
echo "Saved: $OUT/StonicX-latest.apk (v$VER, same signature every time)"
