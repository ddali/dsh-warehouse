// 环境接管探针：验证 PATH 前置、变量指向、幂等与还原。
import os from "node:os";
import { join } from "node:path";
import { adoptEnvironment, releaseEnvironment, toolEnvVars } from "../lib/index.js";

const toolsDir = join(os.tmpdir(), "ai-shared-probe", "tools");
const before = process.env.PATH ?? process.env.Path ?? "";
const beforeVars = {
  npm_config_prefix: process.env.npm_config_prefix,
  PNPM_HOME: process.env.PNPM_HOME,
  UV_TOOL_DIR: process.env.UV_TOOL_DIR,
};

let pass = 0;
const total = 8;
const check = (label, ok, detail) => {
  if (ok) pass++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};

adoptEnvironment(toolsDir);
const after = process.env.PATH ?? process.env.Path ?? "";
const segs = after.split(";");

check("PATH 已前置工具库 bin", segs[0].toLowerCase() === `${toolsDir}\\bin`.toLowerCase(), segs[0]);
check("PATH 已前置 uv bin", segs[1].toLowerCase() === `${toolsDir}\\uv\\bin`.toLowerCase(), segs[1]);
check("原 PATH 段未丢失", before.split(";").every((s) => s === "" || after.includes(s)));

adoptEnvironment(toolsDir);
const twice = process.env.PATH ?? process.env.Path ?? "";
check("重复接管不累加", twice === after, `段数 ${twice.split(";").length}`);

const vars = toolEnvVars(toolsDir);
check("npm 前缀指向工具库", process.env.npm_config_prefix === vars.npm_config_prefix);
check("PNPM_HOME 指向工具库", process.env.PNPM_HOME === vars.PNPM_HOME);

releaseEnvironment();
const restored = process.env.PATH ?? process.env.Path ?? "";
check("卸载后 PATH 还原", restored === before);
check(
  "卸载后变量还原",
  process.env.npm_config_prefix === beforeVars.npm_config_prefix &&
    process.env.PNPM_HOME === beforeVars.PNPM_HOME &&
    process.env.UV_TOOL_DIR === beforeVars.UV_TOOL_DIR,
);

console.log(`\n${pass}/${total} 通过`);
process.exit(pass === total ? 0 : 1);
