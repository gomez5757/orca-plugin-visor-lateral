[English](README.md) · 简体中文

# 侧边栏文件查看器（实验性）

可选、手动开启（opt-in）的 Orca v2 插件，用于为 Orca 渲染器包打补丁，使编辑器文件与 diff 在**右侧边栏**中打开，而不是在中央区域新建分屏。

> **实验性且默认关闭：** 本插件默认处于禁用状态（`enabled: false`）。安装或激活插件**不会**修改任何 Orca 文件，只有你主动开启设置或运行应用补丁命令时才会执行。

## 修改内容

应用补丁后，会更新 Orca 的 `resources/app.asar.unpacked/out/renderer/assets` 目录中的两个解包渲染器文件：

- `client-*.js` — 将 `editor` 和 `diff` 文件的打开操作重定向到右侧边栏，不创建中央分屏，也不切换 `activeTabType`。
- `RightSidebar-*.js` — 在右侧边栏添加简洁的文件标签栏（带返回文件树的文件夹切换按钮、未保存标记圆点及关闭按钮），并按需懒加载动态发现的 `EditorPanel-*.js` 文件。

补丁不硬编码任何包哈希或压缩变量名。补丁器按模式查找 `client-*.js`、`RightSidebar-*.js` 与 `EditorPanel-*.js`，动态解析压缩后的绑定（同时兼容 `<1.4.320` 的 Rollup 包与 `1.4.320+` 的 Rolldown 包），并在写入磁盘前验证每处目标片段都**仅出现一次**。

## 已验证的兼容性

- **Orca `v1.4.320` 官方发布版**（`Orca-1.4.320-arm64-mac.zip`，解包渲染器资源 `client-B2ZPUi_E.js`、`RightSidebar-DTD-2S7D.js`、`EditorPanel-BHEGhENi.js`）：已验证 `apply`、ESM 语法检查、`status`、幂等二次 `apply`、基于 SHA-256 的精确 `revert`、反向 `unsupported_bundle` 测试及 `already_integrated` 检测。
- **原生集成保护（`already_integrated`）：** 如果未来的 Orca 版本已原生内置侧边栏文件查看器（在没有本插件标记的情况下，`client-*.js` / `RightSidebar-*.js` 已包含 `SidebarFileViewer`、`sidebar-file-view` 或 `showFile`），补丁会自动跳过并报告 `already_integrated`，避免重复打补丁。

## 安全保障

- **默认禁用：** `enabled` 默认为 `false`，安装时不会自动运行任何操作。
- **原生集成检测：** 自动识别已内置侧边栏查看器的版本，报告 `already_integrated`，不修改磁盘也不创建备份。
- **精确匹配锁定：** 若当前 Orca 版本结构不同或缺少目标片段，补丁器会立即中止并返回 `unsupported_bundle`，保持所有文件原样不变。
- **SHA-256 校验备份：** 打补丁前会将原始文件连同包含 SHA-256 哈希的 `manifest.json` 备份保存。
- **原子写入与回滚：** 补丁代码会先在内存中完成 ESM 语法验证，再通过临时文件写入并校验哈希；若第二个文件写入失败则自动回滚。
- **版本安全恢复：** 若期间 Orca 已更新，恢复操作会拒绝用旧备份覆盖新版本文件或未知哈希。

## 备份位置

备份按用户存放在 Orca 安装目录之外：

- **Windows：** `%APPDATA%\orca\plugin-backups\visor-lateral`
- **macOS：** `~/Library/Application Support/orca/plugin-backups/visor-lateral`
- **Linux：** `${XDG_CONFIG_HOME:-~/.config}/orca/plugin-backups/visor-lateral`

可通过设置 `ORCA_ASSETS_DIR` 指定自定义渲染器资源目录，或通过 `ORCA_USER_DATA_PATH` 覆盖 Orca 数据目录。

## 命令与设置

| 控制项 | 说明 |
| :--- | :--- |
| 设置 `enabled`（默认 `false`） | 开启时备份并应用补丁；关闭时恢复原始文件。 |
| 设置 `language`（默认 `auto`） | 输出与通知语言。**支持 9 种语言**（`en`、`zh-CN`、`es`、`ja`、`ko`、`pt-BR`、`de`、`fr`、`ru`），设为 `auto` 自动检测。 |
| `Sidebar File Viewer: Apply patch` | 手动备份并应用补丁。 |
| `Sidebar File Viewer: Revert to original` | 从备份恢复经过校验的原始文件。 |
| `Sidebar File Viewer: Check status` | 报告兼容性、补丁状态、资源路径及备份状态。 |

应用或恢复补丁后，请重新加载 Orca（Windows/Linux 按 `Ctrl+R`，macOS 按 `Cmd+R`）以使渲染层改动生效。

## Orca 更新后会发生什么

- Orca 更新会用新哈希和新的压缩代码替换 `resources/app.asar.unpacked/out/renderer/assets/*`，因此补丁会被更新自然覆盖。
- 若新版本的压缩标识符发生变化，插件会自动阻止打补丁，直到针对该版本验证并更新锚点。
- 更新后执行恢复时，插件会拒绝把旧备份文件复制到新版 Orca 中。

注意：本补丁仅修改 `app.asar.unpacked`。在 Electron 严格从 `app.asar` 内部而非解包目录加载渲染器资源的构建版本中，仅修改解包文件不会改变运行时行为。

## 许可证

MIT — Copyright (c) 2026 gomez5757.
