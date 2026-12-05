'use strict';

/**
 * Termux shim: serves the `lightningcss` API from `lightningcss-wasm`.
 *
 * The `lightningcss` npm package loads a napi binding prebuilt for
 * glibc/musl systems — there is no Android/bionic build, so it cannot load
 * inside Termux. `lightningcss-wasm` ships the same API backed by a wasm
 * binary that auto-initializes synchronously on require, making it a
 * drop-in replacement for bundling-time use (that's all Metro needs).
 *
 * Activation: automatic when the native binding fails to load (Termux), or
 * forced with FLICK_LIGHTNINGCSS_WASM=1 (lets desktops test this path).
 * Wired up via `react.nodeExecutableAndArgs` in android/app/build.gradle.
 */

const path = require('path');
const Module = require('module');

const origLoad = Module._load;
const FORCE = process.env.FLICK_LIGHTNINGCSS_WASM === '1';

function tryLoadNative() {
  if (FORCE) return null;
  try {
    return origLoad('lightningcss', null, false);
  } catch {
    return null;
  }
}

const native = tryLoadNative();

if (native) {
  // Native binding works (desktops/CI) — nothing to intercept.
  module.exports = {};
} else {
  // Resolve by package name (from this file's directory) so Node picks the
  // package's exports map — the "node/require" entry (wasm-node.cjs)
  // auto-initializes the wasm module synchronously.
  const shimParent = {
    filename: __filename,
    paths: Module._nodeModulePaths(path.dirname(__filename)),
  };
  const wasm = origLoad('lightningcss-wasm', shimParent, false);

  Module._load = function (request, parent, isMain) {
    if (request === 'lightningcss') return wasm;
    return origLoad(request, parent, isMain);
  };

  module.exports = {};
}
