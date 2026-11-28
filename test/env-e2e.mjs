// 端到端：接管环境后真实 spawn 一个原生 node 子进程，看它继承到的 PATH 与变量。
// 不经过任何 shell 包装器，验证的是 OS 级环境继承。
import { spawnSync } from "node:child_process";
import os from "node:os";
import { join } from "node:path";
import { adoptEnvironment, releaseEnvironment } from "../lib/index.js";

const toolsDir = join(os.tmpdir(), "ai-shared-e2e", "tools");

const probe = () => {
  const out = spawnSync(
    process.execPath,
    ["-e", "process.stdout.write([process.env.PATH, process.env.PNPM_HOME, process.env.npm_config_prefix].join('|'))"],
    { encoding: "utf8" },
  ).stdout;
  return out;
};

const before = probe();
adoptEnvironment(toolsDir);
const after = probe();
releaseEnvironment();
const restored = probe();

let pass = 0;
const total = 4;
const check = (label, ok, detail) => {
  if (ok) pass++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? `  ${detail}` : ""}`);
};

const segs = after.split("|")[0].split(";");
check("子进程 PATH 首段是工具库 bin", segs[0].toLowerCase() === `${toolsDir}\\bin`.toLowerCase(), segs[0]);
check("子进程 PATH 次段是 uv bin", segs[1].toLowerCase() === `${toolsDir}\\uv\\bin`.toLowerCase(), segs[1]);
check("子进程拿到 PNPM_HOME", after.split("|")[1] === `${toolsDir}\\pnpm`, after.split("|")[1]);
check("释放后回落到接管前的值", restored.split("|")[1] === before.split("|")[1], `${before.split("|")[1]} -> ${restored.split("|")[1]}`);

console.log(`\n${pass}/${total} 通过`);
process.exit(pass === total ? 0 : 1);
