# 更新日志

> 每个版本加了什么、改了什么、修了什么，按功能列；不写内部流程和开发过程。

## 0.3.1 - 2026-12-03

### 修复

- **补齐守卫识别的工具名**：写类补上 `apply_patch`、`str_replace_editor`，命令类补上 `exec_command`、`write_stdin`；原名单里的 `patch` 在底座中不存在。`apply_patch` 的落点从 patch 正文 `*** Add/Update/Delete File:` 行提取，命令参数同时兼容 `command` / `cmd` / `shell`。
- **接入 dsh-ops 常驻工具**：写/变更类补上 `ops_write_file`、`ops_edit_file`、`ops_replace`、`ops_copy`、`ops_move`、`ops_remove`、`ops_batch`，命令类补上 `ops_bash`；`ops_copy`/`ops_move` 的 `to` 与 `ops_batch` 的 `root`、`operations[].path/to` 一并纳入落点判断。
- **堵住相对路径绕过**：写/变更类工具给出相对路径时不再放行——守卫是同步纯函数、拿不到会话权威 cwd，无法核验落点，直接拒绝并要求改用共享仓库内的绝对路径。命令行里的相对重定向/下载落点同样拒绝。
- **对齐沙箱可写根**：workspace-write 沙箱默认只放行会话工作区；插件通过 `sandboxPolicy.registerWritableRoot` 把三个共享目录登记为当前会话的显式可写根，避免写共享根被沙箱另一层拦下。登记按会话进行、去重，插件卸载时逐条释放。

## 0.3.0 - 2026-12-03

### 功能

- **前端库复用门禁**：命令或脚本里从 CDN（unpkg、jsdelivr、esm.sh、esm.run、skypack 等）拉取已登记到共享库的前端库时，直接拦截并指向本地共享副本（如 `tools/frontend-libs/three`），引导先复制到项目 vendor，不从 CDN 重复下载。
- **两种拉取方式都识别**：命令行 `curl` / `wget`，以及 Node 脚本里的 `fetch + fs.writeFileSync`。
- **未登记库不误拦**：没在共享库名单里的前端库，仍按原来的落点越界规则判断，库外才拦。

### 改进

- 设置页说明补上前端库复用提示。

## 0.2.1 - 2026-11-28

### 功能

- **环境接管**：工具库目录前置进 PATH，npm / pnpm / uv / bun / pipx 的全局落点指向工具库；裸安装默认就落进库里。
- **落点门禁**：写文件、装包下载越界到库外时拒绝，并给出正确目录；client 半侧提供设置卡片。
- 补充门禁、环境接管与子进程继承自测脚本。

### 文档 / 合规

- 加入 MIT LICENSE 并随发布文件打包。
- 去掉写死的本机盘符与用户名，共享根默认放在用户主目录下，可移植到其他机器。

## 0.2.0 - 2026-11-28（首版）

### 功能

- **共享仓库骨架**：工具库、成品库、草稿库三类落点分设，执行前按落点判定。
