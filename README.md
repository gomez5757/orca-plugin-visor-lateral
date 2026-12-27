# Sidebar File Viewer (Experimental)

[English](README.md) · [简体中文](README.zh-CN.md)

Optional, opt-in Orca v2 plugin that patches Orca's renderer bundles so editor files and diffs open inside the **right sidebar** instead of creating a center split.

> **Experimental & opt-in:** This plugin is **disabled by default** (`enabled: false`). Installing or activating it does **not** modify any Orca files until you explicitly enable the setting or run the apply command.

## What it changes

When applied, the patch updates two unpacked renderer bundles inside Orca's `resources/app.asar.unpacked/out/renderer/assets` directory:

- `client-*.js` — redirects `editor` and `diff` file opens to the right sidebar without creating a center split or switching `activeTabType`.
- `RightSidebar-*.js` — adds a minimal file tab strip inside the right sidebar (with folder toggle back to the file tree, dirty dot, and close button) and lazy-loads the dynamically discovered `EditorPanel-*.js` bundle.

No bundle hashes or minified identifiers are hardcoded. The patcher finds `client-*.js`, `RightSidebar-*.js`, and `EditorPanel-*.js` by pattern, dynamically resolves minified bindings (supporting both `<1.4.320` Rollup and `1.4.320+` Rolldown bundles), and verifies that every target snippet appears **exactly once** before touching disk.

## Verified compatibility

- **Orca `v1.4.320` official release** (`Orca-1.4.320-arm64-mac.zip`, unpacked renderer assets `client-B2ZPUi_E.js`, `RightSidebar-DTD-2S7D.js`, `EditorPanel-BHEGhENi.js`): verified `apply`, ESM syntax checks, `status`, idempotent second `apply`, exact SHA-256 `revert`, negative `unsupported_bundle` test, and `already_integrated` detection.
- **Native integration guard (`already_integrated`):** If a future Orca build ships a native sidebar file viewer (`SidebarFileViewer`, `sidebar-file-view`, or `showFile` in `client-*.js` / `RightSidebar-*.js` without this plugin's marker), patching is skipped cleanly with state `already_integrated` so it never double-patches.

## Safety guarantees

- **Disabled by default:** `enabled` defaults to `false`. Nothing runs automatically on install.
- **Native-integration detection:** Detects already-integrated sidebar file viewer builds and reports `already_integrated` without modifying disk or creating backups.
- **Exact-match lock:** If your Orca build uses different structures or missing targets, the patcher aborts immediately with `unsupported_bundle` and leaves all files untouched.
- **SHA-256 verified backups:** Original bundles are copied with a `manifest.json` containing SHA-256 hashes before patching.
- **Atomic writes & rollback:** Patched bundles are validated for ESM syntax in memory, written via temp files with hash verification, and rolled back if the second write fails.
- **Version-safe revert:** Reverting refuses to overwrite newer bundle filenames or unrecognized hashes if Orca has updated in the meantime.

## Backup locations

Backups are stored per user outside the Orca installation directory:

- **Windows:** `%APPDATA%\orca\plugin-backups\visor-lateral`
- **macOS:** `~/Library/Application Support/orca/plugin-backups/visor-lateral`
- **Linux:** `${XDG_CONFIG_HOME:-~/.config}/orca/plugin-backups/visor-lateral`

Set `ORCA_ASSETS_DIR` to target a custom renderer assets folder or `ORCA_USER_DATA_PATH` to override the Orca data directory.

## Commands & setting

| Control | Description |
| :--- | :--- |
| Setting `enabled` (`false` by default) | Turn on to back up and apply the patch; turn off to restore originals. |
| Setting `language` (`auto` by default) | Output and notification language. Supports: `auto`, `en`, `zh-CN`, `es`, `ja`, `ko`, `pt-BR`, `de`, `fr`, `ru`. |
| `Sidebar File Viewer: Apply patch` | Manually backs up and applies the patch. |
| `Sidebar File Viewer: Revert to original` | Restores the verified original bundles from backup. |
| `Sidebar File Viewer: Check status` | Reports compatibility, patch state, asset path, and backup status. |

After applying or reverting, reload Orca (`Ctrl+R` on Windows/Linux, `Cmd+R` on macOS) for the renderer change to take effect.

## What happens when Orca updates

- Orca updates replace `resources/app.asar.unpacked/out/renderer/assets/*` with new hashes and minified code, so the patch is naturally overwritten by the update.
- If minified identifiers changed in the new build, this plugin automatically blocks patching until updated anchors are verified for that release.
- Running revert after an update will refuse to copy older backed-up bundles onto a newer Orca build.

Note: This patch modifies `app.asar.unpacked`. On builds where Electron loads renderer assets strictly from inside `app.asar` instead of the unpacked directory, modifying unpacked files alone will not change runtime behavior.

## License

MIT — Copyright (c) 2026 gomez5757.

---

## Resumen en español

Plugin v2 **experimental y opcional** para Orca que, solo cuando lo activas a mano (`enabled: true` o con el comando **Apply patch**), hace que los archivos y diffs se abran en la barra lateral derecha en lugar de dividir el centro.

- **Por defecto no toca nada** (`enabled: false`).
- Detecta `client-*.js`, `RightSidebar-*.js` y `EditorPanel-*.js` sin hashes fijos ni identificadores minificados fijos (compatible con `<1.4.320` y verificado contra el release oficial de Orca `v1.4.320`).
- Detecta builds con visor lateral ya integrado de forma nativa (`already_integrated`) y no toca nada ni hace doble parche.
- Se bloquea automáticamente con `unsupported_bundle` si no coinciden exactamente las estructuras esperadas.
- Guarda copia de seguridad con SHA-256 antes de escribir, usa escritura atómica y revierte con **Revert to original** (o desactivando el ajuste). Tras aplicar o revertir, recarga con `Ctrl+R` / `Cmd+R`.
- Al actualizar Orca, el parche se pierde y el plugin no pisa la versión nueva con copias antiguas si cambian los hashes o el código.
