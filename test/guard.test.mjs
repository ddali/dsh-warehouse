// 守卫规则本地自测：不依赖 DSH 宿主，直接喂样例调用。
import os from "node:os";
import { join } from "node:path";
import { evaluate, toolEnvVars } from "../lib/index.js";

const toolsDir = join(os.tmpdir(), "ai-shared-test", "tools");
const outputsDir = join(os.tmpdir(), "ai-shared-test", "outputs");
const draftsDir = join(os.tmpdir(), "ai-shared-test", "drafts");
const cfg = { toolsDir, outputsDir, draftsDir, mode: "enforce" };

const cases = [
  {
    label: "bash 裸安装（无显式落点）→ 放行（环境已接管默认落库）",
    expect: undefined,
    exec: { name: "bash", arguments: { command: "pnpm add lodash", description: "装个包" } },
  },
  {
    label: "pwsh 显式 --prefix 指到库外 → 拒绝",
    expect: "deny",
    exec: { name: "pwsh", arguments: { command: "pnpm add -g some-tool --prefix C:\\Users\\you\\tools\\some", description: "装工具" } },
  },
  {
    label: "curl -o 下载到库外 → 拒绝",
    expect: "deny",
    exec: { name: "bash", arguments: { command: "curl -L -o C:\\Users\\you\\Downloads\\x.zip https://example.com/x.zip" } },
  },
  {
    label: "npm i 显式 --prefix 到工具库 → 放行",
    expect: undefined,
    exec: { name: "bash", arguments: { command: `npm i -g foo --prefix "${toolsDir}"` } },
  },
  {
    label: "write 成品进成品目录 → 放行",
    expect: undefined,
    exec: { name: "write", arguments: { file_path: `${outputsDir}\\demo.html`, content: "<html/>" } },
  },
  {
    label: "write 草稿进草稿目录（正斜杠写法）→ 放行",
    expect: undefined,
    exec: { name: "write", arguments: { file_path: `${draftsDir}/notes.md`, content: "x" } },
  },
  {
    label: "write 落到桌面 → 拒绝",
    expect: "deny",
    exec: { name: "write", arguments: { file_path: "C:\\Users\\you\\Desktop\\demo.html", content: "<html/>" } },
  },
  {
    label: "write 落到会话工作目录 → 拒绝（临时落地不留产物）",
    expect: "deny",
    exec: { name: "write", arguments: { file_path: "C:\\Users\\you\\.dsh\\tmp\\a.txt", content: "x" } },
  },
  {
    label: "write 相对路径 → 放行（由 cwd 决定，无法判定）",
    expect: undefined,
    exec: { name: "write", arguments: { file_path: "demo.html", content: "<html/>" } },
  },
  {
    label: "read 读库外文件 → 放行（读不约束）",
    expect: undefined,
    exec: { name: "read", arguments: { file_path: "C:\\Users\\you\\some.txt" } },
  },
  {
    label: "bash 普通复制（非安装器、无输出参数）→ 放行",
    expect: undefined,
    exec: { name: "bash", arguments: { command: "copy C:\\a.txt C:\\Users\\you\\Desktop\\a.txt", description: "复制" } },
  },
  {
    label: "mkdir 建库内目录 → 放行（非写类工具不判定）",
    expect: undefined,
    exec: { name: "bash", arguments: { command: `mkdir "${toolsDir}\\x"` } },
  },
];

let pass = 0;
for (const c of cases) {
  const reason = evaluate(c.exec, cfg);
  const denied = typeof reason === "string" && reason.length > 0;
  const got = denied ? "deny" : undefined;
  const ok = got === c.expect;
  if (ok) pass++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${c.label}`);
  if (denied) console.log(`       理由: ${reason}`);
  if (!ok) console.log(`       期望 ${c.expect}，实际 ${got}`);
}

// 环境变量映射自检：确认各包管理器落点都指进工具库。
const vars = toolEnvVars(toolsDir);
const expectedVars = {
  npm_config_prefix: toolsDir,
  PNPM_HOME: `${toolsDir}\\pnpm`,
  UV_TOOL_DIR: `${toolsDir}\\uv\\tools`,
  UV_TOOL_BIN_DIR: `${toolsDir}\\uv\\bin`,
};
let envPass = 0;
for (const [k, v] of Object.entries(expectedVars)) {
  const ok = vars[k] === v;
  if (ok) envPass++;
  console.log(`${ok ? "PASS" : "FAIL"}  环境接管 ${k} → ${vars[k]}`);
}

const total = cases.length + Object.keys(expectedVars).length;
console.log(`\n${pass + envPass}/${total} 通过`);
process.exit(pass + envPass === total ? 0 : 1);
