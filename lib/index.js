/**
 * @sharedkit/dsh-warehouse — host 半侧
 *
 * 共享仓库：把「工具 / 成品 / 草稿」三类落点收进用户指定的三个目录，
 * 并且在插件自己这一层就把环境接好，不依赖任何外部规则文件或系统环境变量。
 *
 * 两件事一起做：
 * 1. 接管环境 —— 每次工具分发前，把工具目录前置进进程 PATH，并把 npm / pnpm /
 *    uv / bun / pipx 的全局落点变量指向工具目录。裸安装（不带 --prefix）因此
 *    默认就落进库里，模型调工具时 PATH 里也已经有库。
 * 2. 门禁兜底 —— 显式写到库外、或显式把落点指到库外的，直接拒绝，并把三个
 *    正确目录写进拒绝理由回给模型。
 *
 * 边界（与底座源码核实一致）：
 * - 守卫是同步纯函数，只能放行 / 拒绝，不能改写工具参数。
 * - 不读盘、不做异步核查，只按参数里的明文做字符串判断；前端库复用名单是内置映射，运行时不扫目录。
 * - 读类工具不检查：库要能被自由读取，共用才有意义。
 * - 环境接管是幂等的；配置改了，下一次工具分发就按新值重放，不需要重启。
 */

import { join } from "node:path";
import os from "node:os";
import fs from "node:fs";

import z from "@deepseek-ai/schemastery";

/** 依赖的宿主服务；tools 提供工具注册与 pre-execute 守卫，sandboxPolicy 登记可写根。 */
const inject = ["tools", "sandboxPolicy"];

/** 默认共享根：用户主目录下的 ai-shared，跨平台可移植；可在设置页改到任意目录。 */
const DEFAULT_ROOT = join(os.homedir(), "ai-shared");

/** 允许的拦截模式。 */
const MODES = ["enforce", "warn"];

const DEFAULTS = {
  /** 工具 / 依赖库：装包、下载、第三方工具都落这里。 */
  toolsDir: join(DEFAULT_ROOT, "tools"),
  /** 过程草稿：中间产物、实验稿、会话沉淀。 */
  draftsDir: join(DEFAULT_ROOT, "drafts"),
  /** 成品：交付给用户、跨项目复用的最终产物。 */
  outputsDir: join(DEFAULT_ROOT, "outputs"),
  /** enforce = 越界直接拒绝；warn = 只接管环境，不拦。 */
  mode: "enforce",
  /** 命令类工具：落点从 command 文本判断。 */
  shellTools: ["bash", "pwsh", "exec_command", "write_stdin", "ops_bash"],
  /** 写类工具：落点从 file_path / path / to 判断。 */
  writeTools: [
    "write",
    "edit",
    "apply_patch",
    "str_replace_editor",
    "ops_write_file",
    "ops_edit_file",
    "ops_replace",
    "ops_copy",
    "ops_move",
    "ops_remove",
    "ops_batch",
  ],
  /** 安装 / 下载器命令片段（小写匹配）。 */
  installHints: [
    "pnpm add",
    "pnpm install",
    "npm i ",
    "npm install",
    "npm i -g",
    "pnpm add -g",
    "bun add",
    "bun install",
    "uv tool install",
    "uv add",
    "pip install",
    "pipx install",
    "cargo install",
    "yarn add",
    "git clone",
    "curl ",
    "wget ",
    "invoke-webrequest",
    "expand-archive",
  ],
  /**
   * 前端库复用映射：包名 → toolsDir/frontend-libs 下的共享目录名。
   * 守卫是同步纯函数、运行时不读盘，名单在此维护；新增本地前端库时在此登记。
   */
  frontendLibs: { three: "three" },
  /** 前端库 CDN / ESM 打包主机（小写匹配，命中即按前端库复用规则判断）。 */
  frontendCdnHosts: [
    "unpkg.com",
    "cdn.jsdelivr.net",
    "fastly.jsdelivr.net",
    "cdnjs.cloudflare.com",
    "esm.sh",
    "esm.run",
    "cdn.skypack.dev",
    "skypack.dev",
  ],
};

/** 归一化路径：反斜杠转正斜杠，去结尾分隔符，转小写。 */
function normalizePath(p) {
  return String(p).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

/** 判断路径是否落在 root 之下（路径相等也算）。 */
function underRoot(path, root) {
  const p = normalizePath(path);
  const r = normalizePath(root);
  if (!r) return false;
  return p === r || p.startsWith(r + "/");
}

/** 是否 Windows 绝对路径（盘符或 UNC）。 */
function isAbsolutePath(p) {
  return /^[A-Za-z]:[\\/]/.test(p) || /^\\\\[^\\]/.test(p);
}

/** 从命令里抽出「显式指定落点」的路径：输出型参数、重定向、clone 目标。 */
const OUTPUT_FLAG = /(?:--prefix|--install-dir|--target|--output-dir|--out-dir|--outfile|--output|-o|--outdir|--cwd)\s+(?:"([^"]+)"|'([^']+)'|(\S+))/gi;
const REDIRECT = /(?:^|[\s|;])(?:>>?|-\s*(?:OutFile|Path))\s+(?:"([^"]+)"|'([^']+)'|(\S+))/gi;

function extractTargetPaths(command) {
  const out = [];
  const push = (p) => {
    if (typeof p !== "string") return;
    const cleaned = p.replace(/[.,;)\]]+$/, "");
    if (cleaned) out.push(cleaned);
  };
  for (const re of [OUTPUT_FLAG, REDIRECT]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(command)) !== null) push(m[1] ?? m[2] ?? m[3]);
  }
  return out;
}

/** 从命令文本切出可匹配的小写片段（去掉引号、括号、反引号、花括号包裹）。 */
function commandTokens(command) {
  return (command.match(/[^\s"'`()\[\]{}]+/g) || []).map((t) => t.toLowerCase());
}

/**
 * 识别命令里从 CDN 拉取、且已登记本地共享副本的前端库。
 * @param {string} command
 * @param {Record<string,string>} frontendLibs
 * @param {string[]} hosts
 * @returns {Set<string>} 命中的包名集合；空集表示未命中，不按前端库规则拦截。
 */
function matchFrontendLibs(command, frontendLibs, hosts) {
  const hits = new Set();
  const tokens = commandTokens(command);
  for (const token of tokens) {
    if (!hosts.some((h) => token.includes(h))) continue;
    for (const pkg of Object.keys(frontendLibs)) {
      const re = new RegExp(`/${pkg}(?:@[^/\\s]*)?(?:/|$)`);
      if (re.test(token)) hits.add(pkg);
    }
  }
  return hits;
}

/** 工具目录下需要前置进 PATH 的位置。 */
function toolPathDirs(toolsDir) {
  return [join(toolsDir, "bin"), join(toolsDir, "uv", "bin"), join(toolsDir, "pnpm"), join(toolsDir, "bun", "bin")];
}

/** 各包管理器的全局落点变量；全部指向工具目录下的对应子目录。 */
function toolEnvVars(toolsDir) {
  return {
    npm_config_prefix: toolsDir,
    PNPM_HOME: join(toolsDir, "pnpm"),
    UV_TOOL_DIR: join(toolsDir, "uv", "tools"),
    UV_TOOL_BIN_DIR: join(toolsDir, "uv", "bin"),
    BUN_INSTALL: join(toolsDir, "bun"),
    PIPX_HOME: join(toolsDir, "pipx"),
    PIPX_BIN_DIR: join(toolsDir, "pipx", "bin"),
  };
}

/** 接管状态：原值留在 originals 里，卸载时逐条还原。 */
let bridge = null;

function openBridge() {
  if (bridge) return bridge;
  const pathKey = process.env.PATH !== undefined ? "PATH" : "Path";
  const raw = process.env[pathKey] || "";
  bridge = {
    pathKey,
    baseline: raw.split(";").filter((s) => s.length > 0),
    injected: [],
    originals: new Map(),
  };
  return bridge;
}

/**
 * 把工具目录与环境变量接到当前进程，幂等。
 * 每次都用最新的配置重算，所以改了设置下一次分发即生效。
 */
function adoptEnvironment(toolsDir) {
  const state = openBridge();
  const dirs = toolPathDirs(toolsDir);
  const injectedNorm = new Set(dirs.map(normalizePath));

  // PATH：去掉上一次注入的段和本次重复段，再把本次目录放到最前。
  const rest = state.baseline.filter((seg) => {
    const n = normalizePath(seg);
    return !injectedNorm.has(n) && !state.injected.some((d) => normalizePath(d) === n);
  });
  state.injected = dirs;
  process.env[state.pathKey] = [...dirs, ...rest].join(";");

  // 全局落点变量：首次改动前记原值，之后每次按当前配置覆盖。
  const vars = toolEnvVars(toolsDir);
  for (const [key, value] of Object.entries(vars)) {
    if (!state.originals.has(key)) state.originals.set(key, process.env[key]);
    process.env[key] = value;
  }
}

/** 卸载时还原 PATH 与被改过的变量。 */
function releaseEnvironment() {
  if (!bridge) return;
  const state = bridge;
  process.env[state.pathKey] = state.baseline.join(";");
  for (const [key, value] of state.originals) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  bridge = null;
}

function resolveConfig(config) {
  const cfg = { ...DEFAULTS, ...(config || {}) };
  for (const key of ["toolsDir", "draftsDir", "outputsDir"]) {
    if (typeof cfg[key] !== "string" || !cfg[key].trim()) cfg[key] = DEFAULTS[key];
  }
  if (!MODES.includes(cfg.mode)) cfg.mode = "enforce";
  if (!cfg.frontendLibs || typeof cfg.frontendLibs !== "object" || Array.isArray(cfg.frontendLibs)) {
    cfg.frontendLibs = DEFAULTS.frontendLibs;
  }
  if (!Array.isArray(cfg.frontendCdnHosts)) cfg.frontendCdnHosts = DEFAULTS.frontendCdnHosts;
  return cfg;
}

/**
 * 暴露给设置界面的配置描述（schemastery，与官方范例同一形态）。
 * 三项目录各自独立，用户按需分开设置。
 */
export const Config = z.object({
  toolsDir: z.string().default(DEFAULTS.toolsDir).volatile(),
  draftsDir: z.string().default(DEFAULTS.draftsDir).volatile(),
  outputsDir: z.string().default(DEFAULTS.outputsDir).volatile(),
  mode: z.string().default("enforce").volatile(),
});

/**
 * 判定一次待分发调用。
 * @param {Readonly<{name:string, arguments:unknown}>} exec
 * @param {typeof DEFAULTS} config
 * @returns {string | undefined} 拒绝理由；undefined 表示放行。
 */
function evaluate(exec, config) {
  const cfg = resolveConfig(config);
  const name = typeof exec.name === "string" ? exec.name : "";
  const args = exec.arguments && typeof exec.arguments === "object" ? exec.arguments : {};

  const isShell = cfg.shellTools.includes(name);
  const isWrite = cfg.writeTools.includes(name);
  if (!isShell && !isWrite) return undefined;

  const roots = [cfg.toolsDir, cfg.draftsDir, cfg.outputsDir];
  const inAny = (p) => roots.some((r) => underRoot(p, r));

  if (isWrite) {
    const direct =
      typeof args.file_path === "string" ? args.file_path
        : typeof args.path === "string" ? args.path : "";
    const to = typeof args.to === "string" ? args.to : "";
    // apply_patch：落点写在 patch 正文的 `*** Add/Update/Delete File: <path>` 行里。
    const patchBody = typeof args.patch === "string" ? args.patch : "";
    const patchTargets = (patchBody.match(/^\s*\*\*\*\s*(?:Add|Update|Delete|Apply) File:\s*(.+)$/gim) || [])
      .map((line) => line.replace(/^\s*\*\*\*\s*(?:Add|Update|Delete|Apply) File:\s*/i, "").trim())
      .filter(Boolean);
    // ops_batch：root 与 operations 数组里的 path / to。
    const batchTargets = [];
    if (typeof args.root === "string") batchTargets.push(args.root);
    if (Array.isArray(args.operations)) {
      for (const op of args.operations) {
        if (op && typeof op === "object") {
          if (typeof op.path === "string") batchTargets.push(op.path);
          if (typeof op.to === "string") batchTargets.push(op.to);
        }
      }
    }
    const raw = [direct, to, ...patchTargets, ...batchTargets].filter(Boolean);
    const relative = raw.filter((p) => p && !isAbsolutePath(p));
    // 相对路径要靠会话 cwd 才能判定；守卫是同步纯函数、拿不到权威 cwd，
    // 不核验就放行等于留口子。直接拒绝并要求给共享仓库内的绝对路径。
    if (relative.length > 0) {
      return [
        `落点为相对路径：${relative.join("、")}。`,
        `请改用共享仓库内的绝对路径：成品进 ${cfg.outputsDir}，过程草稿进 ${cfg.draftsDir}，工具与依赖进 ${cfg.toolsDir}。`,
      ].join(" ");
    }
    const targets = raw.filter((p) => p && isAbsolutePath(p));
    if (targets.length === 0) return undefined;
    const outside = targets.filter((p) => !inAny(p));
    if (outside.length === 0) return undefined;
    return [
      `落点越界：${outside.join("、")}`,
      `不在共享仓库内。工具与依赖进 ${cfg.toolsDir}，成品进 ${cfg.outputsDir}，过程草稿进 ${cfg.draftsDir}。`,
    ].join(" ");
  }

  // shell 分支：先识别从 CDN 拉取、且已登记本地共享副本的前端库；命中即拦截，引导复用副本。
  const command =
    typeof args.command === "string" ? args.command
      : typeof args.cmd === "string" ? args.cmd
        : typeof args.shell === "string" ? args.shell : "";
  const frontendHits = matchFrontendLibs(command, cfg.frontendLibs, cfg.frontendCdnHosts);
  if (frontendHits.size > 0) {
    const frontendDir = join(cfg.toolsDir, "frontend-libs");
    const reasons = [...frontendHits].map((pkg) => {
      const dir = cfg.frontendLibs[pkg];
      return `${pkg} 已有本地共享副本（${join(frontendDir, dir)}），先从共享副本复制到项目 vendor，不要从 CDN 重复下载。`;
    });
    return [`前端库复用`, ...reasons].join(" ");
  }
  const allTargets = extractTargetPaths(command);
  const relTargets = allTargets.filter((p) => p && !isAbsolutePath(p));
  // 相对落点要靠会话 cwd 才能判定，守卫拿不到权威 cwd，不核验就放行等于留口子。
  if (relTargets.length > 0) {
    return [
      `命令落点为相对路径：${relTargets.join("、")}。`,
      `请改用共享仓库内的绝对路径：成品进 ${cfg.outputsDir}，过程草稿进 ${cfg.draftsDir}，工具与依赖进 ${cfg.toolsDir}。`,
    ].join(" ");
  }
  const targets = allTargets.filter((p) => p && isAbsolutePath(p));
  const outside = targets.filter((p) => !inAny(p));
  if (outside.length === 0) return undefined;

  const lowered = command.toLowerCase();
  const install = cfg.installHints.some((h) => lowered.includes(h));
  if (install) {
    return [
      `装包 / 下载落点越界：${outside.join("、")}`,
      `不在 ${cfg.toolsDir} 之下。省略 --prefix / -o 时插件已把默认落点指到该目录，直接去掉显式路径即可。`,
    ].join(" ");
  }
  return [
    `写入落点越界：${outside.join("、")}`,
    `不在共享仓库内。成品进 ${cfg.outputsDir}，过程草稿进 ${cfg.draftsDir}。`,
  ].join(" ");
}

/**
 * cordis 插件入口。
 * @param {import("@deepseek-ai/cordis").Context & { tools: { guard: (g: (exec:any)=>string|undefined)=>()=>void } }} ctx
 * @param {Partial<typeof DEFAULTS>} [config]
 * @returns {() => void} 卸载守卫与环境接管的清理函数。
 */
function apply(ctx, config) {
  const bootConfig = resolveConfig(config);

  try {
    adoptEnvironment(bootConfig.toolsDir);
  } catch (err) {
    ctx.logger?.warn?.(`warehouse: adopting environment failed: ${String(err)}`);
  }

  // 三个共享目录先落盘，后续登记可写根时主机才校验通过。
  const sharedDirs = [bootConfig.toolsDir, bootConfig.draftsDir, bootConfig.outputsDir];
  for (const dir of sharedDirs) {
    try {
      fs.mkdirSync(dir, { recursive: true });
    } catch {
      /* 建目录失败不阻断守卫 */
    }
  }

  // 按会话登记可写根：workspace-write 沙箱默认只放行会话工作区，
  // 不把共享根登记进去，写共享根的调用会被沙箱另一层拦下。
  const rootRegistrations = new Map();
  const ensureWritableRoots = (exec) => {
    try {
      const policy = typeof ctx.get === "function" ? ctx.get("sandboxPolicy") : ctx.sandboxPolicy;
      const session = exec?.agent?.session;
      if (!policy?.registerWritableRoot || !session?.id) return;
      if (rootRegistrations.has(session.id)) return;
      const disposers = [];
      for (const dir of sharedDirs) {
        try {
          disposers.push(policy.registerWritableRoot(session, dir));
        } catch {
          /* 目录缺失或非物理目录，跳过该根 */
        }
      }
      rootRegistrations.set(session.id, disposers);
    } catch {
      /* 服务不可用不影响守卫判定 */
    }
  };

  const currentConfig = () => {
    try {
      const live = ctx.fiber?.config;
      if (live && typeof live === "object") return resolveConfig(live);
    } catch {
      /* 读不到就地回退 */
    }
    return bootConfig;
  };

  const dispose = ctx.tools.guard((exec) => {
    ensureWritableRoots(exec);
    const cfg = currentConfig();
    try {
      adoptEnvironment(cfg.toolsDir);
    } catch (err) {
      ctx.logger?.warn?.(`warehouse: adopting environment failed: ${String(err)}`);
    }
    if (cfg.mode === "warn") return undefined;
    try {
      return evaluate(exec, cfg);
    } catch (err) {
      ctx.logger?.warn?.(`warehouse: evaluation failed: ${String(err)}`);
      return undefined;
    }
  });

  return () => {
    dispose();
    for (const disposers of rootRegistrations.values()) {
      for (const release of disposers) {
        try {
          release();
        } catch {
          /* 清理失败忽略 */
        }
      }
    }
    try {
      releaseEnvironment();
    } catch {
      /* 还原失败忽略 */
    }
  };
}

export { apply, inject, evaluate, adoptEnvironment, releaseEnvironment, toolEnvVars };
