"use strict";

import { formattingSettings } from "powerbi-visuals-utils-formattingmodel";

import FormattingSettingsCard = formattingSettings.SimpleCard;
import FormattingSettingsSlice = formattingSettings.Slice;
import FormattingSettingsModel = formattingSettings.Model;

export const ORIENTATION_ITEMS = [
    { value: "auto", displayName: "自动（宽的横着放，高的竖着放）" },
    { value: "horizontal", displayName: "横向" },
    { value: "vertical", displayName: "纵向" }
];
export const DATE_FORMAT_ITEMS = [
    { value: "ymd", displayName: "2024-05-20" },
    { value: "md", displayName: "5月20日" },
    { value: "ym", displayName: "2024年5月" }
];
export const TICK_ITEMS = [
    { value: "auto", displayName: "自动" },
    { value: "year", displayName: "年" },
    { value: "quarter", displayName: "季度" },
    { value: "month", displayName: "月" }
];
export const LEGEND_POSITION_ITEMS = [
    { value: "top", displayName: "上面" },
    { value: "bottom", displayName: "下面" }
];
// 每个类别一个取色器，最多这么多个；再多的类别按主题颜色依次取，不单独给取色器
export const COLOR_SLOTS = 12;

class LayoutCard extends FormattingSettingsCard {
    orientation = new formattingSettings.ItemDropdown({ name: "orientation", displayName: "方向", items: ORIENTATION_ITEMS, value: ORIENTATION_ITEMS[0] });
    proportional = new formattingSettings.ToggleSwitch({ name: "proportional", displayName: "纵向时按日期远近排", value: false });

    name: string = "layout";
    displayName: string = "布局";
    slices: Array<FormattingSettingsSlice> = [this.orientation, this.proportional];
}

class CardCard extends FormattingSettingsCard {
    showDetail = new formattingSettings.ToggleSwitch({ name: "showDetail", displayName: "显示说明", value: true });
    dateFormat = new formattingSettings.ItemDropdown({ name: "dateFormat", displayName: "日期格式", items: DATE_FORMAT_ITEMS, value: DATE_FORMAT_ITEMS[0] });
    maxWidth = new formattingSettings.NumUpDown({ name: "maxWidth", displayName: "卡片最大宽度", value: 190 });
    font = new formattingSettings.FontControl({
        name: "font",
        displayName: "字体",
        fontFamily: new formattingSettings.FontPicker({ name: "fontFamily", value: "Segoe UI, wf_segoe-ui_normal, \"Microsoft YaHei\", helvetica, arial, sans-serif" }),
        fontSize: new formattingSettings.NumUpDown({ name: "fontSize", value: 11 })
    });
    useTheme = new formattingSettings.ToggleSwitch({ name: "useTheme", displayName: "文字颜色跟随报表主题", value: true });
    color = new formattingSettings.ColorPicker({ name: "color", displayName: "文字颜色", value: { value: "#252423" } });

    name: string = "card";
    displayName: string = "卡片";
    slices: Array<FormattingSettingsSlice> = [this.showDetail, this.dateFormat, this.maxWidth, this.font, this.useTheme, this.color];
}

class AxisCard extends FormattingSettingsCard {
    tick = new formattingSettings.ItemDropdown({ name: "tick", displayName: "刻度", items: TICK_ITEMS, value: TICK_ITEMS[0] });
    lineWidth = new formattingSettings.NumUpDown({ name: "lineWidth", displayName: "线的粗细", value: 2 });
    useTheme = new formattingSettings.ToggleSwitch({ name: "useTheme", displayName: "线色跟随报表主题", value: true });
    color = new formattingSettings.ColorPicker({ name: "color", displayName: "线色", value: { value: "#C8C6C4" } });
    showToday = new formattingSettings.ToggleSwitch({ name: "showToday", displayName: "显示「今天」", value: false });

    name: string = "axis";
    displayName: string = "时间轴";
    slices: Array<FormattingSettingsSlice> = [this.tick, this.lineWidth, this.useTheme, this.color, this.showToday];
}

// 颜色：有类别字段时每个类别一个取色器（在 visual.ts 里按数据生成），没有类别时只有一个「事件颜色」。
// 默认值都取报表主题的数据颜色。
class ColorsCard extends FormattingSettingsCard {
    name: string = "dataPoint";
    displayName: string = "颜色";
    slices: Array<FormattingSettingsSlice> = [];
}

class LegendCard extends FormattingSettingsCard {
    show = new formattingSettings.ToggleSwitch({ name: "show", displayName: "显示图例", value: true });
    position = new formattingSettings.ItemDropdown({ name: "position", displayName: "位置", items: LEGEND_POSITION_ITEMS, value: LEGEND_POSITION_ITEMS[0] });

    name: string = "legend";
    displayName: string = "图例";
    topLevelSlice = this.show;
    slices: Array<FormattingSettingsSlice> = [this.position];
}

export class VisualFormattingSettingsModel extends FormattingSettingsModel {
    layoutCard = new LayoutCard();
    cardCard = new CardCard();
    axisCard = new AxisCard();
    colorsCard = new ColorsCard();
    legendCard = new LegendCard();
    cards = [this.layoutCard, this.cardCard, this.axisCard, this.colorsCard, this.legendCard];
}
