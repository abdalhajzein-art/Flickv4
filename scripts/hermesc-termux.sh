#!/usr/bin/env sh
# hermesc wrapper for Termux (Android phones).
#
# The `hermes-compiler` npm package ships hermesc as a statically-linked
# x86_64 Linux binary — it cannot run natively on an aarch64 phone. This
# wrapper runs it under qemu user-mode emulation instead. Install once with:
#
#   pkg install qemu-user-x86-64        # provides qemu-x86_64
#
# (If box64 is installed it is preferred — it is usually faster than qemu.)
set -eu

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
HERMESC="$SCRIPT_DIR/../node_modules/hermes-compiler/hermesc/linux64-bin/hermesc"

if [ ! -x "$HERMESC" ]; then
  echo "hermesc-termux: missing $HERMESC — run 'npm install' at the project root" >&2
  exit 1
fi

if command -v box64 >/dev/null 2>&1; then
  exec box64 "$HERMESC" "$@"
fi

if command -v qemu-x86_64 >/dev/null 2>&1; then
  exec qemu-x86_64 "$HERMESC" "$@"
fi

echo "hermesc-termux: need qemu-x86_64 (pkg install qemu-user-x86-64) or box64" >&2
exit 1
