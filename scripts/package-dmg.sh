#!/usr/bin/env bash
set -euo pipefail

APP_PATH="bin/YourMind.app"
OUTPUT_PATH="bin/YourMind-darwin-universal.dmg"
ZIP_OUTPUT=""
CHECKSUMS_OUTPUT=""
VOLNAME="YourMind"
APP_VERSION=""
BUILD_NUMBER=""

usage() {
  cat <<'EOF'
Usage: scripts/package-dmg.sh [options]

Package a built macOS .app bundle into a compressed UDZO .dmg with an
/Applications drag-and-drop symlink, an optional self-updater .zip archive
containing YourMind.app, and SHA-256 checksum files.

Options:
  --app <path>               Path to the .app bundle (default: bin/YourMind.app)
  --output <path>            Output .dmg path (default: bin/YourMind-darwin-universal.dmg)
  --zip-output <path>        Optional output .zip path for Wails v3 self-updater
  --checksums-output <path>  Optional combined checksums.txt path
  --volname <name>           Mounted DMG volume name (default: YourMind)
  --version <ver>            Stamp CFBundleShortVersionString in Info.plist
  --build-number <num>       Stamp CFBundleVersion in Info.plist
  -h, --help                 Show this help text
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --app)
      APP_PATH="$2"
      shift 2
      ;;
    --output)
      OUTPUT_PATH="$2"
      shift 2
      ;;
    --zip-output)
      ZIP_OUTPUT="$2"
      shift 2
      ;;
    --checksums-output)
      CHECKSUMS_OUTPUT="$2"
      shift 2
      ;;
    --volname)
      VOLNAME="$2"
      shift 2
      ;;
    --version)
      APP_VERSION="$2"
      shift 2
      ;;
    --build-number)
      BUILD_NUMBER="$2"
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option: $1" >&2
      usage >&2
      exit 1
      ;;
  esac
done

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Error: DMG packaging must be run on macOS." >&2
  exit 1
fi

if [[ ! -d "${APP_PATH}" ]]; then
  echo "Error: application bundle not found at '${APP_PATH}'" >&2
  exit 1
fi

STAGING_DIR="$(mktemp -d)"
cleanup() {
  rm -rf "${STAGING_DIR}"
}
trap cleanup EXIT

APP_NAME="$(basename "${APP_PATH}")"
STAGED_APP="${STAGING_DIR}/${APP_NAME}"
PLIST_PATH="${STAGED_APP}/Contents/Info.plist"

ditto "${APP_PATH}" "${STAGED_APP}"

if [[ -n "${APP_VERSION}" && -f "${PLIST_PATH}" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleShortVersionString ${APP_VERSION}" "${PLIST_PATH}" \
    || /usr/libexec/PlistBuddy -c "Add :CFBundleShortVersionString string ${APP_VERSION}" "${PLIST_PATH}"
fi

if [[ -n "${BUILD_NUMBER}" && -f "${PLIST_PATH}" ]]; then
  /usr/libexec/PlistBuddy -c "Set :CFBundleVersion ${BUILD_NUMBER}" "${PLIST_PATH}" \
    || /usr/libexec/PlistBuddy -c "Add :CFBundleVersion string ${BUILD_NUMBER}" "${PLIST_PATH}"
fi

# Strip quarantine/extended attributes and ensure a valid ad-hoc signature
# (required on Apple Silicon and after any Info.plist updates).
/usr/bin/xattr -cr "${STAGED_APP}"
/usr/bin/codesign --force --deep --sign - "${STAGED_APP}"
/usr/bin/codesign --verify --deep --strict "${STAGED_APP}"

# Optionally archive the signed .app bundle as a single-top-level-entry .zip
# for Wails v3 in-app self-updates before adding the /Applications symlink.
if [[ -n "${ZIP_OUTPUT}" ]]; then
  mkdir -p "$(dirname "${ZIP_OUTPUT}")"
  rm -f "${ZIP_OUTPUT}"
  /usr/bin/ditto -c -k --sequesterRsrc --keepParent "${STAGED_APP}" "${ZIP_OUTPUT}"
  echo "Created ${ZIP_OUTPUT} ($(du -h "${ZIP_OUTPUT}" | awk '{print $1}'))"
fi

ln -s /Applications "${STAGING_DIR}/Applications"

mkdir -p "$(dirname "${OUTPUT_PATH}")"
rm -f "${OUTPUT_PATH}" "${OUTPUT_PATH}.sha256"

# Retry briefly if Spotlight or macOS transiently marks the new disk image busy.
ATTEMPT=1
MAX_ATTEMPTS=3
until hdiutil create \
  -volname "${VOLNAME}" \
  -srcfolder "${STAGING_DIR}" \
  -ov \
  -format UDZO \
  -imagekey zlib-level=9 \
  "${OUTPUT_PATH}"; do
  if [[ "${ATTEMPT}" -ge "${MAX_ATTEMPTS}" ]]; then
    echo "Error: hdiutil create failed after ${MAX_ATTEMPTS} attempts." >&2
    exit 1
  fi
  echo "hdiutil create failed on attempt ${ATTEMPT}/${MAX_ATTEMPTS}; retrying in 3s..." >&2
  rm -f "${OUTPUT_PATH}"
  sleep 3
  ATTEMPT=$((ATTEMPT + 1))
done

hdiutil verify "${OUTPUT_PATH}"

(
  cd "$(dirname "${OUTPUT_PATH}")"
  DMG_FILE="$(basename "${OUTPUT_PATH}")"
  shasum -a 256 "${DMG_FILE}" > "${DMG_FILE}.sha256"
  echo "Created ${OUTPUT_PATH} ($(du -h "${DMG_FILE}" | awk '{print $1}'))"
  cat "${DMG_FILE}.sha256"
)

if [[ -n "${CHECKSUMS_OUTPUT}" ]]; then
  mkdir -p "$(dirname "${CHECKSUMS_OUTPUT}")"
  rm -f "${CHECKSUMS_OUTPUT}"
  DMG_DIR="$(dirname "${OUTPUT_PATH}")"
  DMG_FILE="$(basename "${OUTPUT_PATH}")"
  (cd "${DMG_DIR}" && shasum -a 256 "${DMG_FILE}") >> "${CHECKSUMS_OUTPUT}"
  if [[ -n "${ZIP_OUTPUT}" ]]; then
    ZIP_DIR="$(dirname "${ZIP_OUTPUT}")"
    ZIP_FILE="$(basename "${ZIP_OUTPUT}")"
    (cd "${ZIP_DIR}" && shasum -a 256 "${ZIP_FILE}") >> "${CHECKSUMS_OUTPUT}"
  fi
  echo "Created ${CHECKSUMS_OUTPUT}:"
  cat "${CHECKSUMS_OUTPUT}"
fi
