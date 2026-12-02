/**
 * @sharedkit/dsh-warehouse — 浏览器半侧（client）
 *
 * 在「设置」页左侧导航（`settings.section` 槽位）挂一条仓库入口，
 * 点开后读写 host 侧 Config 的四项：工具库、成品、草稿三个目录各自独立设置，
 * 外加拦截模式。
 *
 * 形态：dsh 客户端惰性 CJS factory，由 window.__ModuleLoader__.load 包装；
 * 基座服务（slots / configForms）走 cordis 注入，不做跨插件值导入。
 */

window.__ModuleLoader__.load({
  id: "@sharedkit/dsh-warehouse",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    const { jsx, jsxs } = require("react/jsx-runtime");
    const { useState, useEffect } = require("react");

    /** 与 host 侧 cordis.patch.yml 的 row id 一致；settings namespace 即此值。 */
    const NS = "warehouse";
    /** settings.section 导航条目 id（与 row id 一致即可，不必等于包名）。 */
    const SECTION_ID = "warehouse";
    /** 导航位置，升序；默认条目占 0，仓库条目排在其后。 */
    const ORDER = 100;

    const MODES = [
      { value: "enforce", label: "强制拦截：越界落点直接拒绝" },
      { value: "warn", label: "仅接管环境：不拦截，只保证默认落点在库内" },
    ];

    /** 三个目录的说明，按顺序渲染成三行输入框。 */
    const DIR_FIELDS = [
      {
        key: "toolsDir",
        label: "工具库目录",
        hint: "装包、下载、第三方工具都落这里；同时会被前置进 PATH。",
        placeholder: "~/ai-shared/tools",
      },
      {
        key: "outputsDir",
        label: "成品目录",
        hint: "交付给用户、跨项目复用的最终产物。",
        placeholder: "~/ai-shared/outputs",
      },
      {
        key: "draftsDir",
        label: "草稿目录",
        hint: "中间产物、实验稿、会话沉淀。",
        placeholder: "~/ai-shared/drafts",
      },
    ];

    /**
     * 仓库设置页主体。`form` 由 apply 闭包注入；section 槽位 owner 还会传
     * `{ close }`，本页用不到，原样忽略。
     */
    function WarehouseSection(props) {
      const form = props.form;
      const [snap, setSnap] = useState(() => (form ? form.getSnapshot() : null));

      useEffect(() => {
        if (!form) return undefined;
        return form.subscribe(() => setSnap(form.getSnapshot()));
      }, [form]);

      const state = snap;
      const value = (state && state.value) || {};
      const writable = !state || state.writable !== false;
      const mode = MODES.some((m) => m.value === value.mode) ? value.mode : "enforce";

      if (!form) {
        return jsx("span", { children: "仓库后台未就绪，暂无法配置。" });
      }
      if (!state || state.status === "loading") {
        return jsx("span", { children: "加载中…" });
      }
      if (state.status === "unavailable") {
        return jsx("span", { children: "仓库后台未就绪，暂无法配置。" });
      }

      const bindField = (field) => (event) =>
        form.mutate([{ op: "set", path: [field], value: event.target.value }]);

      return jsxs(
        "div",
        {
          style: { display: "flex", flexDirection: "column", gap: 16, maxWidth: 620 },
          children: [
            jsx("div", {
              style: { opacity: 0.7, lineHeight: 1.5 },
              children:
                "三类落点各自独立设置。插件自己会把工具目录接进 PATH，并让 npm / pnpm / uv / bun / pipx 的默认安装位置指向这里，不需要额外规则或系统环境变量；已归档的前端库优先复用本地副本，不从 CDN 重复下载。",
            }),
            ...DIR_FIELDS.map((f) =>
              jsxs(
                "label",
                {
                  style: { display: "flex", flexDirection: "column", gap: 4 },
                  children: [
                    f.label,
                    jsx("input", {
                      disabled: !writable,
                      value: typeof value[f.key] === "string" ? value[f.key] : "",
                      onChange: bindField(f.key),
                      placeholder: f.placeholder,
                      style: { width: "100%", boxSizing: "border-box" },
                    }),
                    jsx("span", {
                      style: { fontSize: "0.85em", opacity: 0.6 },
                      children: f.hint,
                    }),
                  ],
                },
                f.key,
              ),
            ),
            jsxs(
              "label",
              {
                style: { display: "flex", flexDirection: "column", gap: 4 },
                children: [
                  "拦截模式",
                  jsxs(
                    "select",
                    {
                      disabled: !writable,
                      value: mode,
                      onChange: bindFormMode(form),
                      children: MODES.map((m) =>
                        jsx("option", { value: m.value, children: m.label }, m.value),
                      ),
                    },
                  ),
                ],
              },
            ),
          ],
        },
      );
    }

    function bindFormMode(form) {
      return (event) => form.mutate([{ op: "set", path: ["mode"], value: event.target.value }]);
    }

    function apply(ctx) {
      let form = null;
      try {
        form = ctx.configForms ? ctx.configForms.get(NS) : null;
      } catch (err) {
        console.warn("warehouse: configForms unavailable:", err);
        form = null;
      }
      // 表单控制器随本 fiber 生命周期释放。
      if (form) {
        ctx.effect(
          () => () => {
            try {
              void form.dispose();
            } catch {
              /* 释放失败忽略 */
            }
          },
          "warehouse: form teardown",
        );
      }
      // 在设置页导航注册一条；后台未就绪时页面显示未就绪提示。
      ctx.effect(
        () => {
          try {
            ctx.slots.inject("settings.section", () =>
              ctx.slots.register(
                {
                  name: "settings.section",
                  id: SECTION_ID,
                  order: ORDER,
                  label: () => "共享仓库",
                },
                (props) => jsx(WarehouseSection, Object.assign({ form: form }, props)),
              ),
            );
          } catch (err) {
            console.warn("warehouse: register settings.section failed:", err);
          }
        },
        "warehouse: settings section",
      );
    }

    /** 注入的 cordis 服务名；对应 package.json dsh.client.inject 的基座包。 */
    const inject = ["slots", "configForms"];

    exports.NS = NS;
    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
