"use strict";

/*
 * 里程碑时间轴（大事记）：什么时候发生了什么，一件事一张卡片，不带数值。
 * 横向：一条时间轴按真实日期定位，卡片上下交错；挨得近的自动往外错层，层数不够先收窄卡片、再去掉说明、
 *       再只留事件名，还放不下的只留轴上的圆点（悬停看提示框），保证卡片之间、卡片和竖线之间都不重叠。
 * 纵向：时间轴竖在左边，卡片一件一件往下排（默认等距，也可以按日期远近）。
 * 颜色按类别取报表主题的数据颜色，格式面板里能逐个改。
 * 只用 D3 画 SVG；文字一律 .text() 写入，不用 innerHTML；不联网、不存数据。
 */

import powerbi from "powerbi-visuals-api";
import { FormattingSettingsService, formattingSettings } from "powerbi-visuals-utils-formattingmodel";
import * as d3 from "d3";
import "./../style/visual.less";

import VisualConstructorOptions = powerbi.extensibility.visual.VisualConstructorOptions;
import VisualUpdateOptions = powerbi.extensibility.visual.VisualUpdateOptions;
import IVisual = powerbi.extensibility.visual.IVisual;
import IVisualHost = powerbi.extensibility.visual.IVisualHost;
import IVisualEventService = powerbi.extensibility.IVisualEventService;
import ISelectionManager = powerbi.extensibility.ISelectionManager;
import ISelectionId = powerbi.visuals.ISelectionId;
import ISandboxExtendedColorPalette = powerbi.extensibility.ISandboxExtendedColorPalette;

import { VisualFormattingSettingsModel, COLOR_SLOTS } from "./settings";

type Precision = "y" | "q" | "m" | "d";

interface Ev {
    key: number;            // 排序后的序号
    date: Date;
    t: number;
    precision: Precision;   // 日期层次结构只拖到「年」「月」时，日期只精确到那一级
    title: string;
    category: string | null;
    detail: string;
    color: string;
    selectionId: ISelectionId;
}

interface Category { name: string; color: string; slot: number }

interface Data {
    events: Ev[];
    categories: Category[];
    hasCategory: boolean;
    hasDetail: boolean;
    names: { date: string; title: string; category: string; detail: string };
}

interface Colors { ink: string; text2: string; surface: string; axis: string; hc: boolean; dark: boolean }

// 卡片的一种「内容 + 宽度」组合；放不下时按顺序往后退
interface Mode { date: boolean; detail: boolean; maxW: number }

interface Line { text: string; kind: "date" | "title" | "detail" }

interface Card {
    ev: Ev;
    x0: number; y0: number; w: number; h: number;
    accentRight: boolean;   // 竖线接在卡片右边（靠右边缘的卡片往左翻）
    lines: Line[];
}

interface Dot { ev: Ev; x: number; y: number; stem: string | null; card: Card | null }

interface Scene { cards: Card[]; dots: Dot[]; hidden: number }

const collator = new Intl.Collator("zh-CN", { numeric: true });
const DAY = 864e5;
const GENERIC_FONTS = ["serif", "sans-serif", "monospace", "cursive", "fantasy", "system-ui"];

/** 用 canvas 量字宽，结果缓存；字体名一律加引号，保证 canvas 认得 */
class Measurer {
    private ctx: CanvasRenderingContext2D;
    private family: string;
    private cache = new Map<string, number>();

    constructor(family: string) {
        this.ctx = document.createElement("canvas").getContext("2d");
        this.family = family.split(",").map(s => s.trim().replace(/^["']|["']$/g, "")).filter(s => s)
            .map(s => GENERIC_FONTS.indexOf(s) >= 0 ? s : `"${s}"`).join(", ") || "sans-serif";
    }

    width(text: string, size: number, bold: boolean): number {
        const k = `${bold ? 1 : 0}|${size}|${text}`;
        let w = this.cache.get(k);
        if (w === undefined) {
            this.ctx.font = `${bold ? "bold" : "normal"} ${size}px ${this.family}`;
            w = this.ctx.measureText(text).width;
            this.cache.set(k, w);
        }
        return w;
    }

    /** 放不下就截短加「…」 */
    fit(text: string, size: number, bold: boolean, maxW: number): string {
        if (this.width(text, size, bold) <= maxW) return text;
        const chars = Array.from(text);
        let lo = 0, hi = chars.length;
        while (lo < hi) {
            const mid = Math.ceil((lo + hi) / 2);
            if (this.width(chars.slice(0, mid).join("").trimEnd() + "…", size, bold) <= maxW) lo = mid; else hi = mid - 1;
        }
        return lo > 0 ? chars.slice(0, lo).join("").trimEnd() + "…" : "";
    }
}

export class Visual implements IVisual {
    private host: IVisualHost;
    private events: IVisualEventService;
    private selectionManager: ISelectionManager;
    private formattingSettings: VisualFormattingSettingsModel;
    private formattingSettingsService: FormattingSettingsService;
    private svg: d3.Selection<SVGSVGElement, unknown, null, undefined>;
    private message: d3.Selection<HTMLDivElement, unknown, null, undefined>;
    private persistedNames = "";
    private data: Data | null = null;
    private m: Measurer;
    private f = 11;
    private allowInteractions = true;

    constructor(options: VisualConstructorOptions) {
        this.host = options.host;
        this.events = options.host.eventService;
        this.selectionManager = options.host.createSelectionManager();
        // 有的场合（比如仪表板上的磁贴）不允许交互：只显示，不响应点选
        this.allowInteractions = !options.host.hostCapabilities || options.host.hostCapabilities.allowInteractions !== false;
        this.formattingSettingsService = new FormattingSettingsService();
        const root = d3.select(options.element);
        this.message = root.append("div").classed("hint", true);
        this.svg = root.append("svg").classed("timeline", true);
        // 点空白处清除选择；右键菜单交给 Power BI
        this.svg.on("click", () => { if (this.allowInteractions) this.selectionManager.clear().then(() => this.applySelection()); });
        this.svg.on("contextmenu", (event: MouseEvent) => {
            this.selectionManager.showContextMenu({}, { x: event.clientX, y: event.clientY });
            event.preventDefault();
        });
        this.selectionManager.registerOnSelectCallback(() => this.applySelection());
    }

    public update(options: VisualUpdateOptions) {
        this.events.renderingStarted(options);
        try {
            const dv = options.dataViews && options.dataViews[0];
            this.formattingSettings = this.formattingSettingsService.populateFormattingSettingsModel(VisualFormattingSettingsModel, dv);
            const s = this.formattingSettings;
            const width = options.viewport.width, height = options.viewport.height;
            const vertical = this.isVertical(width, height);
            s.cardCard.color.visible = !s.cardCard.useTheme.value;
            s.axisCard.color.visible = !s.axisCard.useTheme.value;
            s.layoutCard.proportional.visible = s.layoutCard.orientation.value.value !== "horizontal";
            s.axisCard.tick.visible = !vertical;

            const colors = this.resolveColors();
            const data = this.readData(dv, colors, options.viewMode);
            this.data = data;
            this.buildColorSlices(data);
            this.svg.selectAll("*").remove();
            if (!data) {
                this.showMessage("「日期」放事件发生的日期，「事件」放事件名称；「类别」「说明」可以不放。\n日期请选「日期」本身；拖进来变成「日期层次结构」也能用。");
            } else if (data.events.length === 0) {
                this.showMessage("没有能识别的日期。请在日期字段上右键，选「日期」。");
            } else if (width < 60 || height < 60) {
                this.showMessage("");
            } else {
                this.message.style("display", "none");
                this.render(data, colors, width, height, vertical);
            }
            this.events.renderingFinished(options);
        } catch (error) {
            this.events.renderingFailed(options, String(error));
        }
    }

    private isVertical(width: number, height: number): boolean {
        const o = this.formattingSettings.layoutCard.orientation.value.value;
        return o === "vertical" || (o === "auto" && height > width);
    }

    // 高对比度用系统前景/背景色；跟随主题时标题取前景色、日期和说明取次要文字色、线取底色往前景色走一点
    private resolveColors(): Colors {
        const s = this.formattingSettings;
        const pal = this.host.colorPalette as ISandboxExtendedColorPalette;
        if (pal.isHighContrast) {
            const fg = pal.foreground.value, bg = pal.background.value;
            return { ink: fg, text2: fg, surface: bg, axis: fg, hc: true, dark: d3.hsl(bg).l < 0.4 };
        }
        const surface = pal.background ? pal.background.value : "#FFFFFF";
        const themeInk = pal.foreground ? pal.foreground.value : "#252423";
        const themeText2 = pal.foregroundNeutralSecondary ? pal.foregroundNeutralSecondary.value : "#605E5C";
        const ink = s.cardCard.useTheme.value ? themeInk : s.cardCard.color.value.value;
        const text2 = s.cardCard.useTheme.value ? themeText2 : d3.interpolateLab(surface, ink)(0.68);
        const axis = s.axisCard.useTheme.value ? d3.interpolateLab(surface, themeInk)(0.24) : s.axisCard.color.value.value;
        const hsl = d3.hsl(surface);
        return { ink, text2, surface, axis, hc: false, dark: !isNaN(hsl.l) && hsl.l < 0.4 };
    }

    private showMessage(text: string) {
        this.svg.attr("width", 0).attr("height", 0);
        this.message.style("display", text ? "block" : "none").text(text);
    }

    private readData(dv: powerbi.DataView, colors: Colors, viewMode: powerbi.ViewMode): Data | null {
        const table = dv && dv.table;
        if (!table || !table.columns || !table.rows) return null;
        const cols = table.columns;
        const withRole = (role: string) => cols.map((c, i) => c.roles && c.roles[role] ? i : -1).filter(i => i >= 0);
        const dateCols = withRole("date"), titleCol = withRole("title")[0], catCol = withRole("category")[0], detCol = withRole("detail")[0];
        if (!dateCols.length || titleCol === undefined) return null;
        const levels = dateCols.map(i => dateLevel(cols[i]));

        const raw: Array<Omit<Ev, "key" | "color">> = [];
        table.rows.forEach((row, i) => {
            const d = readDate(dateCols.map(c => row[c]), levels);
            if (!d) return;
            const title = row[titleCol];
            raw.push({
                date: d.date, t: d.date.getTime(), precision: d.precision,
                title: title === null || title === undefined || title === "" ? "（空白）" : String(title),
                category: catCol === undefined ? null : blank(row[catCol]) ? "（空白）" : String(row[catCol]),
                detail: detCol === undefined || blank(row[detCol]) ? "" : String(row[detCol]),
                selectionId: this.host.createSelectionIdBuilder().withTable(table, i).createSelectionId()
            });
        });
        // 按日期排；同一天按事件名、类别排，同样的数据每次顺序都一样
        raw.sort((a, b) => a.t - b.t || collator.compare(a.title, b.title) || collator.compare(a.category || "", b.category || "")
            || collator.compare(a.detail, b.detail));

        // 类别按第一次出现的先后取主题颜色；每个类别占一个取色器的位置，位置表存进格式设置，筛选后颜色也不会串
        const pal = this.host.colorPalette;
        const objs = dv.metadata && dv.metadata.objects && dv.metadata.objects.dataPoint || {};
        const custom = (k: string) => { const fill = objs[k] as powerbi.Fill; return fill && fill.solid && fill.solid.color || null; };
        let names: string[] = [];
        try { const p = JSON.parse(String(objs.names || "[]")); if (Array.isArray(p)) names = p.map(String); } catch { names = []; }
        const categories: Category[] = [];
        const byName = new Map<string, Category>();
        const before = JSON.stringify(names);
        // 先按位置表的顺序向主题要颜色，筛选掉一些类别后，剩下的类别颜色不变
        if (!colors.hc) names.forEach(n => pal.getColor(n));
        raw.forEach(r => {
            if (r.category === null || byName.has(r.category)) return;
            let slot = names.indexOf(r.category);
            if (slot < 0 && names.length < COLOR_SLOTS) { names.push(r.category); slot = names.length - 1; }
            const color = colors.hc ? colors.ink : (slot >= 0 && custom(`c${slot}`)) || pal.getColor(r.category).value;
            const c = { name: r.category, color, slot };
            categories.push(c);
            byName.set(r.category, c);
        });
        const after = JSON.stringify(names);
        if (after !== before && after !== this.persistedNames && viewMode !== powerbi.ViewMode.View) {
            this.persistedNames = after;
            this.host.persistProperties({ merge: [{ objectName: "dataPoint", selector: null, properties: { names: after } }] });
        }
        const single = colors.hc ? colors.ink : custom("single") || pal.getColor("timelineChart").value;
        const events: Ev[] = raw.map((r, key) => ({ ...r, key, color: r.category === null ? single : byName.get(r.category).color }));
        const dn = (i: number | undefined, fallback: string) => i === undefined ? fallback : cols[i].displayName;
        return {
            events, categories, hasCategory: catCol !== undefined,
            hasDetail: detCol !== undefined && events.some(e => e.detail !== ""),
            names: {
                date: dateCols.length > 1 ? "日期" : dn(dateCols[0], "日期"), title: dn(titleCol, "事件"),
                category: dn(catCol, "类别"), detail: dn(detCol, "说明")
            }
        };
    }

    // 有类别时每个类别一个取色器（存进 dataPoint.c0…c11），没有类别时一个「事件颜色」
    private buildColorSlices(data: Data | null) {
        const card = this.formattingSettings.colorsCard;
        if (!data) { card.slices = []; return; }
        if (data.hasCategory) {
            card.slices = data.categories.filter(c => c.slot >= 0).map(c => new formattingSettings.ColorPicker({
                name: `c${c.slot}`, displayName: c.name, value: { value: c.color }
            }));
        } else {
            const color = data.events.length ? data.events[0].color : this.host.colorPalette.getColor("timelineChart").value;
            card.slices = [new formattingSettings.ColorPicker({ name: "single", displayName: "事件颜色", value: { value: color } })];
        }
    }

    private fmtDate(e: Ev, full = false): string {
        const d = e.date, y = d.getFullYear(), mo = d.getMonth() + 1, day = d.getDate();
        const p2 = (n: number) => String(n).padStart(2, "0");
        if (e.precision === "y") return `${y}年`;
        if (e.precision === "q") return `${y} 年第 ${Math.floor((mo - 1) / 3) + 1} 季度`;
        const fmt = full ? "ymd" : this.formattingSettings.cardCard.dateFormat.value.value;
        if (e.precision === "m") return fmt === "md" ? `${mo}月` : fmt === "ym" ? `${y}年${mo}月` : `${y}-${p2(mo)}`;
        return fmt === "md" ? `${mo}月${day}日` : fmt === "ym" ? `${y}年${mo}月` : `${y}-${p2(mo)}-${p2(day)}`;
    }

    // ---------- 卡片尺寸 ----------

    private sizeOf(kind: Line["kind"]): number { return kind === "title" ? this.f : Math.round(this.f * 0.9 * 10) / 10; }
    private lh(kind: Line["kind"]): number { return Math.round(this.sizeOf(kind) * 1.45); }
    private get padX() { return Math.round(this.f * 0.8); }
    private get padY() { return Math.round(this.f * 0.55); }
    private readonly accent = 3;

    private cardHeight(mode: Mode): number {
        return this.padY * 2 + (mode.date ? this.lh("date") : 0) + this.lh("title") + (mode.detail ? this.lh("detail") : 0);
    }

    /** 按模式排卡片的文字、算宽度；fixedW 给了就用这个宽度（纵向） */
    private makeCard(e: Ev, mode: Mode, fixedW?: number): Card {
        const want: Line[] = [];
        if (mode.date) want.push({ kind: "date", text: this.fmtDate(e) });
        want.push({ kind: "title", text: e.title });
        if (mode.detail) want.push({ kind: "detail", text: e.detail });
        const chrome = this.padX * 2 + this.accent;
        const content = d3.max(want, l => this.m.width(l.text, this.sizeOf(l.kind), l.kind === "title")) || 0;
        const w = fixedW !== undefined ? fixedW : Math.max(this.f * 4, Math.min(mode.maxW, Math.ceil(content + chrome)));
        const lines = want.map(l => ({ kind: l.kind, text: this.m.fit(l.text, this.sizeOf(l.kind), l.kind === "title", w - chrome) }));
        return { ev: e, x0: 0, y0: 0, w, h: this.cardHeight(mode), accentRight: false, lines };
    }

    private modes(data: Data, maxW: number): Mode[] {
        const detail = data.hasDetail && this.formattingSettings.cardCard.showDetail.value;
        const out: Mode[] = [];
        if (detail) out.push({ date: true, detail: true, maxW }, { date: true, detail: true, maxW: maxW * 0.8 });
        out.push({ date: true, detail: false, maxW: maxW * (detail ? 0.8 : 1) }, { date: true, detail: false, maxW: maxW * 0.66 });
        out.push({ date: false, detail: false, maxW: maxW * 0.66 }, { date: false, detail: false, maxW: maxW * 0.5 });
        return out;
    }

    // ---------- 画 ----------

    private render(data: Data, colors: Colors, width: number, height: number, vertical: boolean) {
        const s = this.formattingSettings;
        const family = s.cardCard.font.fontFamily.value;
        this.f = Math.max(6, Math.min(40, s.cardCard.font.fontSize.value));
        this.m = new Measurer(family);
        this.svg.attr("width", width).attr("height", height)
            .style("font-family", family)
            .style("--tl-focus", colors.ink);

        // 图例
        const lg = s.legendCard;
        const showLegend = lg.show.value && data.hasCategory && data.categories.length > 0;
        const legendH = showLegend ? this.legendHeight(data, width) : 0;
        const legendTop = lg.position.value.value !== "bottom";
        const top = legendTop ? legendH : 0;
        const bottom = height - (legendTop ? 0 : legendH);

        const scene = vertical
            ? this.layoutVertical(data, colors, width, top, bottom)
            : this.layoutHorizontal(data, colors, width, top, bottom);
        this.drawEvents(scene, colors);
        if (showLegend) this.drawLegend(data, colors, width, legendTop ? 0 : height - legendH);
        if (scene.hidden > 0) {
            const note = vertical ? `还有 ${scene.hidden} 件没放下，把图拉高一点或筛选一下` : `另有 ${scene.hidden} 件放不下，悬停圆点查看`;
            this.svg.append("text").classed("note", true).attr("x", width - 2).attr("y", bottom - 3).attr("text-anchor", "end")
                .attr("font-size", this.sizeOf("detail")).style("fill", colors.text2).text(note);
        }
        this.bindInteractions(data);
        this.applySelection();
    }

    private legendItems(data: Data, width: number) {
        const size = this.sizeOf("detail"), r = size * 0.42, gap = size * 1.4;
        const rowH = Math.round(size * 2);
        let x = 0, row = 0;
        return data.categories.map(c => {
            const w = r * 2 + size * 0.5 + this.m.width(c.name, size, false);
            if (x > 0 && x + w > width) { x = 0; row++; }
            const item = { c, x, row, w };
            x += w + gap;
            return item;
        }).map(it => ({ ...it, y: it.row * rowH + rowH / 2, r, size, rowH }));
    }

    private legendHeight(data: Data, width: number): number {
        const items = this.legendItems(data, width);
        return (d3.max(items, i => i.row) + 1) * items[0].rowH + Math.round(this.f * 0.4);
    }

    private drawLegend(data: Data, colors: Colors, width: number, y0: number) {
        const items = this.legendItems(data, width);
        const g = this.svg.append("g").classed("legend", true).attr("transform", `translate(1,${y0})`);
        const item = g.selectAll<SVGGElement, typeof items[0]>("g.legend-item").data(items).enter().append("g").classed("legend-item", true)
            .attr("transform", d => `translate(${d.x},${d.y})`);
        item.append("circle").attr("cx", d => d.r).attr("r", d => d.r).attr("fill", d => d.c.color);
        item.append("text").attr("x", d => d.r * 2 + d.size * 0.5).attr("dominant-baseline", "central")
            .attr("font-size", d => d.size).style("fill", colors.text2).text(d => d.c.name);
    }

    /** 横向：按日期定位，贪心错层 */
    private layoutHorizontal(data: Data, colors: Colors, width: number, top: number, bottom: number): Scene {
        const f = this.f, evs = data.events;
        const tickSize = this.sizeOf("detail");
        const dotR = Math.max(4, Math.round(f * 0.42));
        const margin = Math.max(10, f);
        const t0 = evs[0].t, t1 = evs[evs.length - 1].t;
        const pad = Math.max((t1 - t0) * 0.03, 12 * DAY);
        const x = d3.scaleTime().domain([new Date(t0 - pad), new Date(t1 + pad)]).range([margin, width - margin]);
        const maxW = Math.max(f * 6, this.formattingSettings.cardCard.maxWidth.value);
        const modes = this.modes(data, maxW);
        const hgap = Math.round(f * 0.6), vgap = Math.round(f * 0.55);
        const gapAbove = dotR + Math.round(f * 0.7);
        const band = Math.round(tickSize * 1.9) + 4;   // 轴下面写刻度的那一条
        const noteH = Math.round(f * 1.6);

        const attempt = (mode: Mode, reserve: number) => {
            const b = bottom - reserve;
            const side = Math.max(0, (b - top - gapAbove - band - 4) / 2);
            const axisY = top + 2 + side + gapAbove;
            const h = this.cardHeight(mode);
            const levelsAbove = Math.floor((side + vgap) / (h + vgap));
            const levelsBelow = Math.floor((b - (axisY + band) + vgap) / (h + vgap));
            type Box = { sx: number; x0: number; x1: number };
            type P = Box & { c: Card; level: number; side: number; e: Ev };
            const placed: P[][] = [[], []];
            // 卡片盖住了某个圆点的位置：那个事件的竖线就过不去（同一天、竖线贴着色条的除外）
            const blocks = (p: Box, sx: number) => sx > p.x0 - 5 && sx < p.x1 + 5 && Math.abs(sx - p.sx) > 1;
            // 同一层不能挨着；低层的卡片不能挡住高层的竖线，反过来也一样
            const ok = (sideIdx: number, level: number, c: Box) => placed[sideIdx].every(p =>
                p.level === level ? (c.x1 + hgap <= p.x0 || p.x1 + hgap <= c.x0)
                    : p.level < level ? !blocks(p, c.sx) : !blocks(c, p.sx));
            const shut = (sideIdx: number, sx: number) => placed[sideIdx].some(p => p.level === 0 && blocks(p, sx));
            const xs = evs.map(e => x(e.date));
            const half = this.accent / 2;
            const items: P[] = [];
            const dots: Dot[] = [];
            // 从最右边那件往左放。卡片默认往右伸，盖住的只会是已经放好的圆点，只要放到比它们高的层就行，
            // 不会把还没放的事件堵死。每件试 上/下 × 卡片朝右/朝左，取「层数 + 代价」最小的：
            // 朝左翻的卡片会盖住左边还没放的圆点，盖住要扣分，盖住之后那件上下都过不去扣重分；
            // 一样好就和右边那张反着放，上下交错。同样的输入每次结果一样。
            let lastSide = (evs.length - 1) % 2 === 0 ? 1 : 0, hidden = 0;
            for (let i = evs.length - 1; i >= 0; i--) {
                const e = evs[i], sx = xs[i];
                const c = this.makeCard(e, mode);
                const anchors: Array<{ x0: number; right: boolean }> = [];
                if (sx - half + c.w <= width - 1) anchors.push({ x0: sx - half, right: false });
                if (sx + half - c.w >= 1) anchors.push({ x0: sx + half - c.w, right: true });
                if (!anchors.length) anchors.push({ x0: Math.max(1, Math.min(width - 1 - c.w, sx - c.w / 2)), right: false });
                let best: P = null, bestCost = Infinity;
                [1 - lastSide, lastSide].forEach(sideIdx => anchors.forEach(a => {
                    const box = { sx, x0: a.x0, x1: a.x0 + c.w };
                    const n = sideIdx === 0 ? levelsAbove : levelsBelow;
                    let level = 0;
                    while (level < n && !ok(sideIdx, level, box)) level++;
                    if (level >= n) return;
                    let cover = 0, dead = 0;
                    for (let j = i - 1; j >= 0 && xs[j] > box.x0 - 5; j--) {
                        if (!blocks(box, xs[j])) continue;
                        cover++;
                        if (level === 0 && shut(1 - sideIdx, xs[j])) dead++;
                    }
                    const cost = level + dead * 5 + cover * 0.25 + (a.right ? 0.05 : 0);
                    if (cost < bestCost - 1e-9) {
                        bestCost = cost;
                        best = { ...box, c: { ...c, x0: a.x0, accentRight: a.right }, level, side: sideIdx, e };
                    }
                }));
                if (!best) { hidden++; dots.push({ ev: e, x: sx, y: axisY, stem: null, card: null }); continue; }
                lastSide = best.side;
                placed[best.side].push(best);
                items.push(best);
            }

            // 空间有富余时把卡片往外推一点，竖线长一些更好看（上下推一样多）
            const usedH = (sideIdx: number) => {
                const n = d3.max(placed[sideIdx], p => p.level + 1) || 0;
                return n ? n * h + (n - 1) * vgap : -1;
            };
            const spare = [side - usedH(0), b - axisY - band - usedH(1)].filter((v, k) => usedH(k) >= 0);
            const extra = Math.max(0, Math.min(f * 6, (d3.min(spare) || 0) * 0.5));
            // 按日期先后排进页面，Tab 键从左往右走
            items.sort((p1, p2) => p1.e.key - p2.e.key);
            const cards: Card[] = items.map(p => {
                const c = p.c;
                c.y0 = p.side === 0 ? axisY - gapAbove - extra - h - p.level * (h + vgap) : axisY + band + extra + p.level * (h + vgap);
                const stemX = c.accentRight ? c.x0 + c.w - half : c.x0 + half;
                const stem = p.side === 0 ? `M${stemX},${axisY - dotR}V${c.y0 + h}` : `M${stemX},${axisY + dotR}V${c.y0}`;
                dots.push({ ev: p.e, x: p.sx, y: axisY, stem, card: c });
                return c;
            });
            dots.sort((a, b2) => a.ev.key - b2.ev.key);
            return { cards, dots, hidden, axisY };
        };

        let best: ReturnType<typeof attempt> = null;
        for (const mode of modes) {
            const r = attempt(mode, 0);
            if (!best || r.hidden < best.hidden) best = r;
            if (r.hidden === 0) break;
        }
        if (best.hidden > 0) {
            // 要写「另有 N 件」，底下留一行再排一遍
            let again: ReturnType<typeof attempt> = null;
            for (const mode of modes) {
                const r = attempt(mode, noteH);
                if (!again || r.hidden < again.hidden) again = r;
            }
            best = again;
        }
        this.drawAxisH(x, best.axisY, width, top, bottom - (best.hidden > 0 ? noteH : 0), colors, dotR);
        return { cards: best.cards, dots: best.dots, hidden: best.hidden };
    }

    private drawAxisH(x: d3.ScaleTime<number, number>, axisY: number, width: number, top: number, bottom: number, colors: Colors, dotR: number) {
        const s = this.formattingSettings;
        const g = this.svg.append("g").classed("axis", true);
        const lw = Math.max(0.5, Math.min(8, s.axisCard.lineWidth.value));
        const [d0, d1] = x.domain();
        const [r0, r1] = x.range();
        const size = this.sizeOf("detail");
        const ticks = this.ticks(d0, d1, (r1 - r0) / ((d1.getTime() - d0.getTime()) / (30.44 * DAY)), size);

        // 今天：一条淡淡的虚线，在卡片后面
        const today = new Date();
        const showToday = s.axisCard.showToday.value && today >= d0 && today <= d1;
        if (showToday) {
            g.append("line").attr("x1", x(today)).attr("x2", x(today)).attr("y1", top + 2).attr("y2", bottom - 2)
                .attr("stroke", colors.hc ? colors.ink : this.host.colorPalette.getColor("今天").value).attr("stroke-width", 1.2)
                .attr("stroke-dasharray", "4 3").attr("opacity", 0.8);
        }
        g.append("line").attr("x1", r0 - 4).attr("x2", r1 + 4).attr("y1", axisY).attr("y2", axisY)
            .attr("stroke", colors.axis).attr("stroke-width", lw).attr("stroke-linecap", "round");
        ticks.minor.forEach(d => g.append("line").attr("x1", x(d)).attr("x2", x(d)).attr("y1", axisY).attr("y2", axisY + 3)
            .attr("stroke", colors.axis).attr("stroke-width", 1));
        ticks.major.forEach(d => {
            const year = d.getMonth() === 0;
            g.append("line").attr("x1", x(d)).attr("x2", x(d)).attr("y1", axisY - (year ? 5 : 0)).attr("y2", axisY + (year ? 6 : 4))
                .attr("stroke", year ? colors.text2 : colors.axis).attr("stroke-width", year ? 1.5 : 1);
        });

        // 刻度文字：年份优先（加粗），再写开头的年份，最后是月 / 季度，挤的跳过
        const labels: Array<{ text: string; x: number; bold: boolean; color: string }> = [];
        const taken: Array<[number, number]> = [];
        const tryPut = (text: string, cx: number, bold: boolean, color: string, anchorStart = false) => {
            const w = this.m.width(text, size, bold);
            let lx = anchorStart ? cx : cx - w / 2;
            lx = Math.max(1, Math.min(width - 1 - w, lx));
            if (taken.some(([a, b]) => lx < b + size * 0.8 && a < lx + w + size * 0.8)) return;
            taken.push([lx, lx + w]);
            labels.push({ text, x: lx, bold, color });
        };
        if (showToday) tryPut("今天", x(today), true, colors.ink);
        const years = new Set<number>();
        ticks.major.filter(d => d.getMonth() === 0).forEach(d => { years.add(d.getFullYear()); tryPut(String(d.getFullYear()), x(d), true, colors.ink); });
        // 开头不在 1 月 1 日的话，最左边补写起始年份
        const firstYear = this.data.events[0].date.getFullYear();
        if (!years.has(firstYear)) tryPut(String(firstYear), r0, true, colors.ink, true);
        ticks.major.filter(d => d.getMonth() !== 0).forEach(d => tryPut(ticks.label(d), x(d), false, colors.text2));
        g.selectAll("text.tick").data(labels).enter().append("text").classed("tick", true)
            .attr("x", d => d.x).attr("y", axisY + 6 + size * 0.95).attr("dominant-baseline", "central")
            .attr("font-size", size).style("font-weight", d => d.bold ? "bold" : "normal").style("fill", d => d.color)
            .attr("stroke", colors.surface).attr("stroke-width", 3).attr("stroke-linejoin", "round").style("paint-order", "stroke")
            .text(d => d.text);
        void dotR;
    }

    /** 自动选刻度：月够宽写月，不够写季度，再不够只写年 */
    private ticks(d0: Date, d1: Date, pxPerMonth: number, size: number) {
        const setting = this.formattingSettings.axisCard.tick.value.value;
        const need = this.m.width("10月", size, false) + size * 1.6;
        const gran = setting !== "auto" ? setting : pxPerMonth >= need ? "month" : pxPerMonth * 3 >= need ? "quarter" : "year";
        // 最后一件事之后留的那一小段不画年份刻度，免得像是事情发生在下一年
        const last = this.data.events[this.data.events.length - 1].date;
        const months = d3.timeMonth.range(d3.timeMonth.ceil(d0), d1).filter(d => d.getMonth() !== 0 || d <= last);
        const major = gran === "month" ? months : gran === "quarter" ? months.filter(d => d.getMonth() % 3 === 0) : months.filter(d => d.getMonth() === 0);
        let minor: Date[] = [];
        if (gran === "quarter" && pxPerMonth >= 7) minor = months.filter(d => d.getMonth() % 3 !== 0);
        if (gran === "year" && pxPerMonth * 3 >= 7) minor = months.filter(d => d.getMonth() % 3 === 0 && d.getMonth() !== 0);
        const label = (d: Date) => gran === "quarter" ? `Q${d.getMonth() / 3 + 1}` : `${d.getMonth() + 1}月`;
        return { major, minor, label };
    }

    /** 纵向：轴在左边，卡片一件一件往下排；默认等距，开了「按日期远近」就按日期定位再往下推开 */
    private layoutVertical(data: Data, colors: Colors, width: number, top: number, bottom: number): Scene {
        const f = this.f, evs = data.events;
        const s = this.formattingSettings;
        const proportional = s.layoutCard.proportional.value;
        const dotR = Math.max(4, Math.round(f * 0.42));
        const yearSize = this.sizeOf("title");
        const gutter = Math.ceil(this.m.width("2025", yearSize, true)) + 4;
        const axisX = gutter + Math.round(f * 0.9);
        const cardX = axisX + dotR + Math.round(f * 1.1);
        const maxW = Math.max(f * 6, s.cardCard.maxWidth.value);
        const cardW = Math.max(f * 5, Math.min(width - cardX - 2, maxW * 2));
        const gap = Math.round(f * 0.7);
        const y0 = top + 4, noteH = Math.round(f * 1.6);
        // 纵向没有日期刻度，卡片上的日期不能省；宽度是固定的，只看内容不同的几种
        const modes = this.modes(data, maxW).filter(m => m.date).filter((m, i, all) => i === 0 || m.detail !== all[i - 1].detail);
        // 圆点对齐卡片第一行
        const dotOffset = (mode: Mode) => this.padY + (mode.date ? this.lh("date") : this.lh("title")) / 2;
        const axisLw = Math.max(0.5, Math.min(8, s.axisCard.lineWidth.value));

        // 等距：能放下就排，空间多了间距放宽一点
        const equal = (mode: Mode, b: number) => {
            const h = this.cardHeight(mode), n = evs.length, avail = b - y0;
            const fits = n * h + (n - 1) * gap <= avail;
            const k = fits ? n : Math.max(0, Math.floor((avail - noteH + gap) / (h + gap)));
            const step = k > 1 ? Math.min((avail - h) / (k - 1), h + gap * 2.2) : 0;
            return { h, k, step, tops: d3.range(k).map(i => y0 + i * Math.max(h + gap, fits ? step : h + gap)) };
        };
        // 按日期：先按日期定位，往下推开不重叠；超出底部再从下往上推
        const prop = (mode: Mode, b: number) => {
            const h = this.cardHeight(mode), off = dotOffset(mode);
            const y = d3.scaleTime().domain([evs[0].date, evs[evs.length - 1].date]).range([y0 + off, Math.max(y0 + off, b - h + off)]);
            const tops = evs.map(e => y(e.date) - off);
            for (let i = 1; i < tops.length; i++) tops[i] = Math.max(tops[i], tops[i - 1] + h + gap);
            if (tops.length) tops[tops.length - 1] = Math.min(tops[tops.length - 1], b - h);
            for (let i = tops.length - 2; i >= 0; i--) tops[i] = Math.min(tops[i], tops[i + 1] - h - gap);
            return { h, y, tops, fits: !tops.length || tops[0] >= y0 - 0.5 };
        };

        const cards: Card[] = [], dots: Dot[] = [];
        const g = this.svg.append("g").classed("axis", true);
        let hidden = 0;
        if (!proportional || evs.length < 2) {
            let pick = null as ReturnType<typeof equal>, mode: Mode = null;
            for (const m of modes) { const r = equal(m, bottom); pick = r; mode = m; if (r.k === evs.length) break; }
            hidden = evs.length - pick.k;
            const shown = evs.slice(0, pick.k);
            const off = dotOffset(mode);
            if (shown.length) {
                g.append("line").attr("x1", axisX).attr("x2", axisX).attr("y1", pick.tops[0] + off)
                    .attr("y2", pick.tops[pick.k - 1] + off).attr("stroke", colors.axis).attr("stroke-width", axisLw).attr("stroke-linecap", "round");
            }
            let lastYear = NaN;
            shown.forEach((e, i) => {
                const c = this.makeCard(e, mode, cardW);
                c.x0 = cardX; c.y0 = pick.tops[i];
                const dy = c.y0 + off;
                cards.push(c);
                dots.push({ ev: e, x: axisX, y: dy, stem: `M${axisX + dotR},${dy}H${cardX}`, card: c });
                const yr = e.date.getFullYear();
                if (yr !== lastYear) {
                    g.append("text").classed("tick", true).attr("x", gutter).attr("y", dy).attr("text-anchor", "end").attr("dominant-baseline", "central")
                        .attr("font-size", yearSize).style("font-weight", "bold").style("fill", colors.ink).text(String(yr));
                    lastYear = yr;
                }
            });
        } else {
            let pick = null as ReturnType<typeof prop>, mode: Mode = null;
            for (const m of modes) { const r = prop(m, bottom); pick = r; mode = m; if (r.fits) break; }
            const off = dotOffset(mode);
            let tops = pick.tops, keep = evs.length, y = pick.y;
            if (!pick.fits) {
                // 最省地方的样式也放不下：只排前面放得下的几件，挨着排
                keep = Math.max(1, equal(mode, bottom).k);
                hidden = evs.length - keep;
                tops = d3.range(keep).map(i => y0 + i * (pick.h + gap));
                y = d3.scaleTime().domain([evs[0].date, evs[keep - 1].date]).range([y0 + off, tops[keep - 1] + off]);
            }
            const [ya, yb] = y.range();
            g.append("line").attr("x1", axisX).attr("x2", axisX).attr("y1", ya - 4).attr("y2", yb + 4)
                .attr("stroke", colors.axis).attr("stroke-width", axisLw).attr("stroke-linecap", "round");
            // 年份刻度：每年 1 月 1 日一道，年份写在左边
            const [d0, d1] = y.domain();
            const taken: number[] = [];
            const yearTick = (d: Date, yy: number) => {
                if (taken.some(t => Math.abs(t - yy) < yearSize * 1.5)) return;
                taken.push(yy);
                g.append("line").attr("x1", axisX - 5).attr("x2", axisX + 5).attr("y1", yy).attr("y2", yy).attr("stroke", colors.text2).attr("stroke-width", 1.5);
                g.append("text").classed("tick", true).attr("x", gutter).attr("y", yy).attr("text-anchor", "end").attr("dominant-baseline", "central")
                    .attr("font-size", yearSize).style("font-weight", "bold").style("fill", colors.ink).text(String(d.getFullYear()));
            };
            d3.timeYear.range(d3.timeYear.ceil(d0), d1).forEach(d => yearTick(d, y(d)));
            yearTick(d0, ya);
            if (s.axisCard.showToday.value) {
                const today = new Date();
                if (today >= d0 && today <= d1) {
                    g.append("line").attr("x1", axisX - 6).attr("x2", width - 2).attr("y1", y(today)).attr("y2", y(today))
                        .attr("stroke", colors.hc ? colors.ink : this.host.colorPalette.getColor("今天").value).attr("stroke-dasharray", "4 3").attr("opacity", 0.8);
                }
            }
            evs.slice(0, keep).forEach((e, i) => {
                const c = this.makeCard(e, mode, cardW);
                c.x0 = cardX; c.y0 = tops[i];
                const ty = Math.max(ya, Math.min(yb, y(e.date))), cy = c.y0 + off, mid = (axisX + dotR + cardX) / 2;
                cards.push(c);
                dots.push({ ev: e, x: axisX, y: ty, stem: `M${axisX + dotR},${ty}C${mid},${ty} ${mid},${cy} ${cardX},${cy}`, card: c });
            });
        }
        return { cards, dots, hidden };
    }

    private drawEvents(scene: Scene, colors: Colors) {
        const f = this.f;
        const dotR = Math.max(4, Math.round(f * 0.42));
        // 竖线在最下面，然后是圆点，卡片压在最上面
        const stems = this.svg.insert("g", "g.axis").classed("stems", true);
        stems.selectAll<SVGPathElement, Dot>("path.ev").data(scene.dots.filter(d => d.stem)).enter().append("path").classed("ev", true)
            .attr("d", d => d.stem).attr("fill", "none").attr("stroke", d => d.ev.color).attr("stroke-width", 1.2).attr("opacity", 0.75);

        const dots = this.svg.append("g").classed("dots", true).selectAll<SVGGElement, Dot>("g.ev").data(scene.dots).enter().append("g")
            .classed("ev", true).classed("dot", true).attr("transform", d => `translate(${d.x},${d.y})`);
        dots.append("circle").attr("r", dotR + 5).attr("fill", "transparent");
        dots.append("circle").attr("r", dotR).attr("fill", d => d.ev.color).attr("stroke", colors.surface).attr("stroke-width", 2);
        // 没放下卡片的圆点也能用键盘选到
        dots.filter(d => !d.card).attr("tabindex", 0).attr("role", "button")
            .attr("aria-label", d => `${this.fmtDate(d.ev, true)} ${d.ev.title}`);

        const cards = this.svg.append("g").classed("cards", true).selectAll<SVGGElement, Card>("g.ev").data(scene.cards).enter().append("g")
            .classed("ev", true).classed("card", true).attr("transform", d => `translate(${d.x0},${d.y0})`)
            .attr("tabindex", 0).attr("role", "button").attr("aria-label", d => `${this.fmtDate(d.ev, true)} ${d.ev.title}`);
        const r = Math.min(6, Math.round(f * 0.45)), a = this.accent;
        cards.append("path").classed("box", true)
            .attr("d", d => cardPath(d.w, d.h, r, d.accentRight))
            .attr("fill", d => colors.hc ? colors.surface : d3.interpolateLab(colors.surface, d.ev.color)(colors.dark ? 0.15 : 0.1))
            .attr("stroke", colors.hc ? colors.ink : "none");
        cards.append("rect").attr("x", d => d.accentRight ? d.w - a : 0).attr("width", a).attr("height", d => d.h).attr("fill", d => d.ev.color);
        cards.each((d, i, nodes) => {
            const g = d3.select(nodes[i]);
            let y = this.padY;
            const tx = (d.accentRight ? 0 : a) + this.padX;
            d.lines.forEach(l => {
                const lh = this.lh(l.kind);
                g.append("text").classed(l.kind, true).attr("x", tx).attr("y", y + lh / 2).attr("dominant-baseline", "central")
                    .attr("font-size", this.sizeOf(l.kind)).style("font-weight", l.kind === "title" ? "bold" : "normal")
                    .style("fill", l.kind === "title" ? colors.ink : colors.text2).text(l.text);
                y += lh;
            });
        });
    }

    private bindInteractions(data: Data) {
        const n = data.names;
        const tip = (event: MouseEvent, e: Ev) => {
            const items = [{ displayName: n.date, value: this.fmtDate(e, true) }, { displayName: n.title, value: e.title }];
            if (e.category !== null) items.push({ displayName: n.category, value: e.category });
            if (e.detail) items.push({ displayName: n.detail, value: e.detail });
            return { coordinates: [event.clientX, event.clientY], isTouchEvent: false, dataItems: items, identities: [e.selectionId] };
        };
        const select = (event: MouseEvent | KeyboardEvent, e: Ev) => {
            event.stopPropagation();
            if (!this.allowInteractions) return;
            this.selectionManager.select(e.selectionId, event.ctrlKey || event.metaKey).then(() => this.applySelection());
        };
        this.svg.selectAll<SVGGElement, Dot | Card>("g.ev")
            .on("mouseover", (event: MouseEvent, d) => this.host.tooltipService.show(tip(event, d.ev)))
            .on("mousemove", (event: MouseEvent, d) => this.host.tooltipService.move(tip(event, d.ev)))
            .on("mouseout", () => this.host.tooltipService.hide({ immediately: true, isTouchEvent: false }))
            .on("click", (event: MouseEvent, d) => select(event, d.ev))
            .on("keydown", (event: KeyboardEvent, d) => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(event, d.ev); }
            })
            .on("contextmenu", (event: MouseEvent, d) => {
                event.stopPropagation();
                event.preventDefault();
                this.selectionManager.showContextMenu(d.ev.selectionId, { x: event.clientX, y: event.clientY });
            });
        // 点图例：选中这个类别的全部事件
        this.svg.selectAll<SVGGElement, { c: Category }>("g.legend-item").on("click", (event: MouseEvent, d) => {
            event.stopPropagation();
            if (!this.allowInteractions) return;
            const ids = data.events.filter(e => e.category === d.c.name).map(e => e.selectionId);
            this.selectionManager.select(ids, event.ctrlKey || event.metaKey).then(() => this.applySelection());
        });
    }

    private applySelection() {
        if (!this.svg) return;
        const ids = this.selectionManager.getSelectionIds() as ISelectionId[];
        const on = (e: Ev) => !ids.length || ids.some(id => id.equals(e.selectionId));
        this.svg.selectAll<SVGElement, Dot | Card>(".ev").attr("opacity", d => on(d.ev) ? null : 0.25)
            .classed("selected", d => ids.length > 0 && on(d.ev));
        this.svg.selectAll<SVGPathElement, Dot>("g.stems path.ev").attr("opacity", d => on(d.ev) ? 0.75 : 0.15);
    }

    public getFormattingModel(): powerbi.visuals.FormattingModel {
        return this.formattingSettingsService.buildFormattingModel(this.formattingSettings);
    }
}

/** 卡片底：接竖线的那一边是直角（贴着色条），另一边圆角 */
function cardPath(w: number, h: number, r: number, accentRight: boolean): string {
    r = Math.min(r, h / 2, w / 2);
    if (!accentRight) {
        return `M0,0H${w - r}A${r},${r} 0 0 1 ${w},${r}V${h - r}A${r},${r} 0 0 1 ${w - r},${h}H0Z`;
    }
    return `M${w},0V${h}H${r}A${r},${r} 0 0 1 0,${h - r}V${r}A${r},${r} 0 0 1 ${r},0Z`;
}

function blank(v: powerbi.PrimitiveValue): boolean {
    return v === null || v === undefined || String(v).trim() === "";
}

// ---------- 日期 ----------

type Level = "date" | "y" | "q" | "m" | "d";

/** 日期层次结构拖进来会拆成 年 / 季度 / 月份 / 日 几列，按列名认出是哪一级 */
function dateLevel(col: powerbi.DataViewMetadataColumn): Level {
    const q = String(col.queryName || ""), name = String(col.displayName || "");
    const last = (q.split(".").pop() || "").trim();
    const test = (s: string): Level | null => {
        const t = s.toLowerCase();
        if (t === "year" || t === "年" || t === "年份") return "y";
        if (t === "quarter" || t === "季度") return "q";
        if (t === "month" || t === "月份" || t === "月") return "m";
        if (t === "day" || t === "日" || t === "天") return "d";
        return null;
    };
    if (/date hierarchy|日期层次结构|variation/i.test(q)) return test(last) || test(name) || "date";
    return "date";
}

const MONTHS_EN = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const CN_NUM: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };

function toFullDate(v: powerbi.PrimitiveValue): Date | null {
    if (v instanceof Date) return isNaN(v.getTime()) ? null : new Date(v.getUTCFullYear(), v.getUTCMonth(), v.getUTCDate());
    if (typeof v === "string") {
        const m = /^\s*(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/.exec(v);
        if (m) {
            const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
            return isNaN(d.getTime()) ? null : d;
        }
    }
    return null;
}

function monthOf(v: powerbi.PrimitiveValue): number | null {
    if (typeof v === "number") return v >= 1 && v <= 12 ? Math.floor(v) : null;
    const s = String(v).trim().toLowerCase();
    const digits = /(\d{1,2})/.exec(s);
    if (digits) { const n = Number(digits[1]); return n >= 1 && n <= 12 ? n : null; }
    const en = MONTHS_EN.findIndex(m => s.startsWith(m));
    if (en >= 0) return en + 1;
    const cn = /^([一二三四五六七八九十]+)月/.exec(s);
    return cn && CN_NUM[cn[1]] ? CN_NUM[cn[1]] : null;
}

function readDate(values: powerbi.PrimitiveValue[], levels: Level[]): { date: Date; precision: Precision } | null {
    // 有完整日期的列就用它
    for (let i = 0; i < values.length; i++) {
        if (levels[i] !== "date" && !(values[i] instanceof Date)) continue;
        const d = toFullDate(values[i]);
        if (d) return { date: d, precision: "d" };
    }
    // 日期层次结构：年 + 季度 / 月份 / 日 拼起来
    let y: number = null, q: number = null, mo: number = null, day: number = null;
    values.forEach((v, i) => {
        if (v === null || v === undefined) return;
        const l = levels[i] === "date" && values.length === 1 && typeof v === "number" && v > 1000 && v < 3000 ? "y" : levels[i];
        if (l === "y") { const n = Number(v); if (n > 1000 && n < 3000) y = n; }
        if (l === "q") { const m = /(\d)/.exec(String(v)); if (m && +m[1] >= 1 && +m[1] <= 4) q = +m[1]; }
        if (l === "m") mo = monthOf(v);
        if (l === "d") { const n = Number(v); if (n >= 1 && n <= 31) day = n; }
    });
    if (y === null) return null;
    if (mo !== null) return { date: new Date(y, mo - 1, day || 1), precision: day ? "d" : "m" };
    if (q !== null) return { date: new Date(y, (q - 1) * 3, 1), precision: "q" };
    return { date: new Date(y, 0, 1), precision: "y" };
}
