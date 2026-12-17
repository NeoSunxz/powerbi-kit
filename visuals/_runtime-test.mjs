// 运行时测试台：用 jsdom + 模拟的 Power BI 宿主，真实调用 visual.update()，模拟悬停/点击/交叉筛选回调，收集所有同步和异步异常
// 用法（在某个 visual 目录下，需要先 npm i --no-save jsdom）：node ..\_runtime-test.mjs
// 输出 JSON：每个场景的 err（null = 通过）、svgChildren（渲染出的元素数）、点击后 selected/tooltips
// 注意：SVG 文字测量用桩（每字符 6px），只验证逻辑，不验证像素级布局。
import fs from "fs";
import path from "path";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

const dir = process.cwd();
const req = createRequire(path.join(dir, "package.json"));
const ts = req("typescript");
const { JSDOM } = req("jsdom");

// ---------- 编译 visual.ts（含 settings.ts）为 CJS，放到 .tmp/rt ----------
const outDir = path.join(dir, ".tmp", "rt"); fs.rmSync(outDir, { recursive: true, force: true }); fs.mkdirSync(outDir, { recursive: true });
for (const f of ["visual.ts", "settings.ts"]) {
  const src = fs.readFileSync(path.join(dir, "src", f), "utf8");
  const js = ts.transpileModule(src, { compilerOptions: { target: ts.ScriptTarget.ES2020, module: ts.ModuleKind.CommonJS, experimentalDecorators: true, esModuleInterop: true } }).outputText
    .replace(/require\(["'][^"']*visual\.less["']\);?/, "");   // less 不需要
  fs.writeFileSync(path.join(outDir, f.replace(/\.ts$/, ".js")), js);
}
// visual.js 里 require("./settings") 能解析（同目录）；require("powerbi-visuals-api") 等从 visual 的 node_modules 解析：
// 在 .tmp/rt 下放一个 node_modules junction 太脏，改为 hook Module._resolveFilename 把 bare specifier 转到 visual 目录
const Module = req("module");
const origResolve = Module._resolveFilename;
const nmReq = createRequire(path.join(dir, "package.json"));
Module._resolveFilename = function (request, parent, ...rest) {
  if (request === "powerbi-visuals-utils-formattingmodel") return path.join(outDir, "fmt-stub.js");
  if (request.startsWith(".")) {
    // 同目录不带扩展名的相对引用（ts moduleResolution=node 编译产物）：补 .js
    try { return origResolve.call(this, request, parent, ...rest); } catch { return origResolve.call(this, request + ".js", parent, ...rest); }
  }
  try { return nmReq.resolve(request); } catch { return origResolve.call(this, request, parent, ...rest); }
};
fs.writeFileSync(path.join(outDir, "fmt-stub.js"), `
  // 最小替身：只提供 update() 用到的 populateFormattingSettingsModel（从 dataView.objects 回填默认值）和 buildFormattingModel
  const isObj = (v) => v && typeof v === "object";
  function populate(Model, dv) {
    const m = new Model();
    // ItemDropdown 的 value 是 { value, displayName } 对象；ToggleSwitch/NumUpDown/ColorPicker 的 value 是原始值或 { value }
    const mangle = (s, v) => {
      if (v === undefined) return;
      if (isObj(s.value) && !Array.isArray(s.value) && "value" in s.value) s.value.value = v.value !== undefined ? v.value : v;
      else s.value = (isObj(v) && "value" in v && Object.keys(v).length === 1) ? v.value : v;
    };
    const objects = (dv && dv.metadata && dv.metadata.objects) || {};
    for (const card of m.cards || []) {
      const o = objects[card.name] || {};
      for (const s of card.slices || []) {
        // CompositeSlice（FontControl）：子项
        if (Array.isArray(s.slices)) { s.slices.forEach(sub => mangle(sub, o[sub.name])); continue; }
        mangle(s, o[s.name]);
      }
    }
    return m;
  }
  function build(m) { return { cards: [], descriptors: {} }; }
  class FormattingSettingsService { populateFormattingSettingsModel = populate; buildFormattingModel = build; }
  class Slice { constructor(o = {}) { Object.assign(this, o); if (this.value && typeof this.value === "object" && !Array.isArray(this.value) && this.value.value === undefined) this.value = { value: this.value }; } }
  const formattingSettings = { Slice, SimpleCard: class {}, CompositeCard: class {}, Group: class {}, Model: class { cards = []; },
    ToggleSwitch: Slice, NumUpDown: Slice, ColorPicker: Slice, ItemDropdown: Slice, TextInput: Slice, FontControl: class extends Slice {}, FontPicker: Slice };
  module.exports = { FormattingSettingsService, formattingSettings };
`);

// ---------- jsdom + SVG 桩 ----------
const dom = new JSDOM(`<!doctype html><html><body><div id="host" style="width:600px;height:400px"></div></body></html>`, { pretendToBeVisual: true });
const { window } = dom;
const g = globalThis;
for (const k of ["window", "document", "HTMLElement", "SVGElement", "Element", "Node", "MouseEvent", "Event", "getComputedStyle"]) g[k] = window[k];
// SVG 文字测量桩：每个字符 6px
window.SVGElement.prototype.getComputedTextLength = function () { return (this.textContent || "").length * 6; };
window.SVGElement.prototype.getBBox = function () { return { x: 0, y: 0, width: 100, height: 14 }; };
window.SVGElement.prototype.raise = window.SVGElement.prototype.raise || function () {};
g.requestAnimationFrame = (f) => setTimeout(f, 0);

// ---------- 模拟 Power BI 宿主 ----------
let seq = 0;
class SelId { constructor(key) { this.key = key; this.id = ++seq; } equals(o) { if (!(o instanceof SelId)) throw new Error(`ISelectionId.equals 收到非法参数: ${String(o)} (type ${typeof o})`); return o.key === this.key; } getSelector() { return { id: this.id }; } getKey() { return this.key; } }
const makeBuilder = () => {
  const b = {
    withCategory(cat, i) { b.key = `c${cat.source.queryName}[${i}]`; return b; },
    withSeries(vals, grp) { b.key = `s${grp.name}`; return b; },
    withTable(t, i) { b.key = `t${i}`; return b; },
    createSelectionId() { return new SelId(b.key); },
  };
  return b;
};
const host = {
  colorPalette: {
    isHighContrast: false, background: { value: "#FFFFFF" }, foreground: { value: "#252423" }, foregroundNeutralSecondary: { value: "#605E5C" },
    getColor: (name) => ({ value: "#" + [1, 2, 3].map((_, i) => ((name.charCodeAt(i) || 65) * 37 % 200 + 30).toString(16).padStart(2, "0")).join("") }),
  },
  eventService: { renderingStarted() {}, renderingFinished() {}, renderingFailed(o, e) { throw new Error("renderingFailed: " + e); } },
  tooltipService: { calls: [], show(t) { this.calls.push(["show", t]); }, move(t) { this.calls.push(["move", t]); }, hide(o) { this.calls.push(["hide", o]); } },
  selectionManager: {
    ids: [], cb: null,
    select(id, multi) { this.ids = multi ? [...this.ids, id] : [id]; return Promise.resolve(); },
    clear() { this.ids = []; return Promise.resolve(); },
    getSelectionIds() { return this.ids; },
    registerOnSelectCallback(cb) { this.cb = cb; },
    showContextMenu(id, pos) { this.ctx = { id, pos }; },
  },
  createSelectionManager() { return this.selectionManager; },
  createSelectionIdBuilder() { return makeBuilder(); },
  locale: "zh-CN",
};

// ---------- 构造 DataView 并驱动 ----------
const visualMod = req(path.join(outDir, "visual.js"));
const Visual = visualMod.default || visualMod.Visual;
const element = document.getElementById("host");
const visual = new Visual({ element, host, storage: null, localizationManager: { getDisplayName: (k) => k } });

const results = [];
// .then() 里的异常会成为 unhandledRejection：先收集起来，每个场景结束再核对
const rejections = [];
process.on("unhandledRejection", (e) => { rejections.push(e && e.message ? e.message : String(e)); });
const tick = () => new Promise((r) => setTimeout(r, 20));
const run = async (label, dv, { clickIndex = 0, expect = null } = {}) => {
  host.selectionManager.ids = []; host.tooltipService.calls = []; rejections.length = 0;
  const vp = { width: 600, height: 400 };
  let err = null;
  try { visual.update({ dataViews: dv ? [dv] : [], viewport: vp, type: { ext: {} }, metadata: { objects: dv && dv.metadata && dv.metadata.objects }, host }); } catch (e) { err = e; }
  await tick();
  if (!err && rejections.length) err = new Error("after update: " + rejections.join(" | "));
  const status = { label, err: err && err.message, svgChildren: element.querySelectorAll("svg > *").length, hint: (element.querySelector(".hint") || {}).textContent };
  if (!err && dv) {
    // 悬停 + 点击第一/指定个数据元素
    const sel = element.querySelector("g.row, path.petal, rect.cell, rect.day, g.item, div.ic-card");
    const all = element.querySelectorAll("g.row, path.petal, rect.cell, rect.day, g.item, div.ic-card");
    const target = all[clickIndex] || all[0];
    if (target) {
      try {
        for (const type of ["mouseover", "mousemove"]) target.dispatchEvent(new window.MouseEvent(type, { bubbles: true, clientX: 10, clientY: 10, view: window }));
        target.dispatchEvent(new window.MouseEvent("click", { bubbles: true, clientX: 10, clientY: 10, view: window }));
      } catch (e) { status.err = "interaction: " + e.message; }
      await tick();  // 让 select().then(applySelection) 跑完
      if (rejections.length) status.err = (status.err ? status.err + " | " : "") + "after click: " + rejections.join(" | ");
      status.clickTarget = target.tagName + "." + (target.getAttribute("class") || "");
      status.selected = host.selectionManager.ids.length;
      status.tooltips = host.tooltipService.calls.filter(c => c[0] === "show").length;
      // 模拟宿主回调（交叉筛选生效后宿主会触发）
      try { host.selectionManager.cb && host.selectionManager.cb(); } catch (e) { status.err = (status.err ? status.err + " | " : "") + "after-select re-apply: " + e.message; }
    }
  }
  results.push(status);
};

// 公共：分类 + 一个数值
const cat = (name, vals, role = "category") => ({ source: { displayName: name, queryName: name, roles: { [role]: true }, index: 0, type: 2048 }, values: vals, identity: vals.map(() => ({})), identityFields: [] });
const col = (name, role, vals) => ({ source: { displayName: name, queryName: name, roles: { [role]: true }, index: 1, type: 1, format: "" }, values: vals });
const categorical = (categories, values) => ({ categorical: { categories, values, metadata: { columns: [...categories.map(c => c.source), ...values.map(v => v.source)] } } });
const md = (objects) => ({ objects });

const V = (name) => path.basename(dir);
const n = V();
switch (n) {
  case "bulletChart": {
    await run("空数据", null);
    await run("缺目标", categorical([cat("门店", ["A", "B"])], [col("实际", "actual", [10, 20])]));
    await run("正常", categorical([cat("门店", ["A", "B", "C"])], [col("实际", "actual", [10, 20, null]), col("目标", "target", [12, 15, 30])]), { clickIndex: 1 });
    await run("全为目标0", categorical([cat("门店", ["A"])], [col("实际", "actual", [10]), col("目标", "target", [0])]));
    break;
  }
  case "dumbbell": {
    await run("空数据", null);
    await run("正常（含 start=0）", categorical([cat("门店", ["A", "B", "C", "D"])], [col("2024", "start", [100, 0, null, 50]), col("2025", "end", [120, 30, 40, 60])]), { clickIndex: 1 });
    await run("按变化排序", categorical([cat("门店", ["A", "B", "C"])], [col("2024", "start", [100, 0, 50]), col("2025", "end", [120, 30, 60])]), { clickIndex: 2 });
    break;
  }
  case "paretoChart": {
    await run("空数据", null);
    await run("正常 12 类（触发合并）", categorical([cat("产品", Array.from({ length: 12 }, (_, i) => "P" + (i + 1)))], [col("销售额", "value", [100, 90, 80, 70, 60, 50, 40, 30, 20, 10, 5, 1])]), { clickIndex: 2 });
    await run("含 0 和负数", categorical([cat("产品", ["A", "B", "C", "D"])], [col("销售额", "value", [100, 0, -5, 50])]));
    break;
  }
  case "roseChart": {
    await run("空数据", null);
    await run("正常", categorical([cat("门店", ["A", "B", "C"])], [col("销售额", "value", [100, 50, 0])]), { clickIndex: 0 });
    await run("单类别", categorical([cat("门店", ["A"])], [col("销售额", "value", [100])]));
    break;
  }
  case "waffle": {
    await run("空数据", null);
    await run("正常", categorical([cat("品类", ["咖啡", "茶", "甜点", "其他"])], [col("销售额", "value", [45300, 30200, 15150, 9900])]), { clickIndex: 5 }); // 点第 6 个格子
    break;
  }
  case "calendarHeatmap": {
    await run("空数据", null);
    const dates = ["2024-01-01", "2024-01-02", "2024-06-15", "2025-03-03"];
    await run("正常", categorical([cat("日期", dates, "date")], [col("销售额", "value", [100, 200, null, 300])]), { clickIndex: 0 });
    await run("日期层次结构（无法识别）", categorical([cat("年", [2024, 2025], "date")], [col("销售额", "value", [100, 200])]));
    break;
  }
  case "bumpChart": {
    await run("空数据", null);
    // grouped(): 两个系列 × 3 个时间点
    const groups = (names, series) => {
      const cols = names.map((nm, si) => ({ source: { displayName: "销售额", queryName: "p" + si, roles: { value: true }, index: 1 }, values: series[si], identity: null, levelValues: [], identityFields: [] }));
      cols.source = { displayName: "产品", queryName: "产品", roles: { series: true }, index: 1 };
      cols.grouped = () => series.map((_, i) => ({ name: names[i], values: cols }));
      return cols;
    };
    const cv = (times, vals) => ({ categorical: { categories: [cat("月份", times, "time")], values: vals } });
    await run("正常", cv(["1月", "2月", "3月"], groups(["A", "B", "C"], [[100, 50, 30], [50, 100, 90], [30, 60, 100]])), { clickIndex: 1 });
    await run("缺一期", cv(["1月", "2月", "3月"], groups(["A", "B"], [[100, null, 30], [50, 100, 90]])));
    break;
  }
  case "imageCards": {
    const table = (cols, rows) => ({ table: { columns: cols, rows, identity: [], identityFields: [] } });
    const c = (displayName, role) => ({ displayName, queryName: displayName, roles: { [role]: true }, index: 0, type: 0, format: "" });
    const png = "iVBOR" + "A".repeat(120);
    await run("空数据", null);
    await run("正常（含坏图片、缺数值）", table([c("产品", "category"), c("图片", "image"), c("品类", "subtitle"), c("销售额", "value"), c("同比", "value2")],
      [["拿铁", png, "咖啡", 1200, 0.12], ["摩卡", "javascript:alert(1)", "咖啡", null, null], ["（坏数据）", "<script>", "", 900, -0.05]]), { clickIndex: 1 });
    break;
  }
}
console.log(JSON.stringify(results, null, 1));