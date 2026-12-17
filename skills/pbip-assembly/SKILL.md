---
name: pbip-assembly
description: 把语义模型和报表组装成 Power BI Desktop 真能打开的 PBIP 项目，重点是接入自定义 .pbiviz 视觉对象。当用户说"做个 PBIP / Power BI 项目"、"用示例数据做个 demo"、"把组件加进报表"、"这几个组件都试一下"，或者报"无法加载报表"、"未将对象引用设置到对象的实例"、"空页面能开、有图就挂"、"自定义视觉对象显示不出来 / 提示 add it to this report first"、"导入 pbiviz 后报错"时使用。只要任务涉及 PBIP 目录结构、report.json、resourcePackages、visual.json 与自定义组件的配合，就用这个 skill，哪怕用户没提 PBIP 这三个字。
---

# PBIP 组装：把模型和报表拼成能打开的项目

模型建好了、图表数据也对，但 Desktop 一打开就"无法加载报表"——这类失败几乎都不是数据问题，而是**项目骨架的格式问题**。PBIP 由十来个配置文件组成，每种都锁死了 schema 版本，而且新旧格式互斥；报错信息又极其含糊（"未将对象引用设置到对象的实例"可能意味着五六种完全不同的错误）。靠猜和试错迭代，一次要重启 Desktop 一分钟，几小时就没了。

所以这个 skill 的核心不是"教你写 visual.json"，而是**把试错换成查表**。

## 铁律：有能打开的同类项目，就别自己拼

动手前先问一句、先搜一遍：**这台机器上有没有已经能打开的 PBIP？** 别人的 demo、上次做的项目、用户随手放的参考示例，都算。

一次真实对比：同样是把 8 个自定义组件做成 demo，从零手写 PBIP 骨架并逐个试错，两小时卡在"报表打不开"；换成复制一个已验证能打开的 PBIP、只改数据源路径，五分钟就出图了。

原因很直接：一个能打开的 PBIP 里，十几个文件的 schema 版本、字段名、目录层级、组件注册关系全都是对的，而这些东西**没有任何一处能从报错信息反推出来**。复制它等于免费拿到了全部正确配置。手写则等于要独立猜对十几个互不相关的细节，任何一处错都会导致同样的"无法加载报表"。

所以默认路径是：

1. **找底座**：`Get-ChildItem` 搜 `*.pbip`（项目目录、`dataset/`、`models/`、用户给过的路径都翻一遍）
2. **验证底座**：用 Desktop 打开它，确认能正常加载
3. **复制**：整目录复制到工作区，排除 `.pbi/` 缓存（缓存里是旧数据，复制过来反而要重新刷新）
4. **跑一遍 `scripts/check_pbip.py`**：底座自己也可能有缺陷。见过一个"设计版"报表结构校验通过，但它的另一份报表虽然解压了 5 个组件却一个都没在 `report.json` 注册——复制过来正好继承这个坑。校验脚本能立刻暴露出来。
5. **改配置**：数据源路径、表名、页面、视觉对象，都在这个能跑的骨架上改
6. **增量加东西**：新组件照着已有组件的 `visual.json` 抄结构

只有在"确实找不到任何可运行项目"时，才进入下面的手写路径。

## 手写时的最小骨架

必需文件一个都不能少，缺任何一个 Desktop 都打不开，而且报错各不相同。完整内容模板见 `references/skeleton-files.md`，这里只列关系和易错点。

```
<项目名>.pbip                                  ← version + artifacts + settings
<项目名>.Report/
├─ .platform                                   ← $schema(2.0.0) + metadata + config
├─ definition.pbir                             ← version "4.0" + datasetReference.byPath "../<模型目录>"
├─ definition/
│  ├─ version.json                             ← version "2.0.0"
│  ├─ report.json                              ← ★resourcePackages 在这里
│  └─ pages/
│     ├─ pages.json                            ← pageOrder + activePageName
│     └─ <pageName>/
│        ├─ page.json
│        └─ visuals/<20位hex>/visual.json
├─ CustomVisuals/<guid>/                       ← 解压后的 pbiviz（还需在 report.json 注册）
└─ StaticResources/RegisteredResources/        ← 自定义主题
<项目名>.SemanticModel/
├─ .platform
├─ definition.pbism                            ← version "4.2"
├─ definition/
│  ├─ database.tmdl
│  ├─ model.tmdl
│  ├─ relationships.tmdl
│  └─ tables/*.tmdl
└─ .pbi/cache.abf                              ← 数据缓存；有它用户打开即见数
```

三个最容易踩反的地方：

- **`.pbip` 不要写 `schema` 字段**。新版文档里带它，但 Desktop 会报 `Property 'schema' has not been defined`；老格式只有 `version`/`artifacts`/`settings`。
- **`.platform` 的字段名是 `$schema`（带美元符）**，值是 `fabric/gitIntegration/platformProperties/2.0.0`，结构是 `metadata.type` + `config.logicalId`。写成 `schema` 或 `1.1.0` 都会报 `Expected '$schema' property ... to follow patterns`。
- **`definition.pbir` 要 `version: "4.0"`**，路径用 `../` 指回模型目录。写成带 `$schema` 的新格式会报 `Missing version`。

## 自定义 .pbiviz 接入：三步，缺一不可

这一步最容易漏，而且漏了之后的症状完全看不出原因——组件位置是空的，或者整页报表打不开。

1. **解压到 `Report/CustomVisuals/<guid>/`**。guid 从包内 `package.json` 的 `visual.guid` 读，不是文件名。
2. **在 `definition/report.json` 的 `resourcePackages` 里注册**：
   ```json
   {"name": "<guid>", "type": "CustomVisual",
    "items": [{"name": "<guid>.pbiviz.json", "path": "<guid>.pbiviz.json", "type": "CustomVisualMetadata"}]}
   ```
   只做第 1 步的话，Desktop 会提示"要查看此自定义视觉对象，请先将其添加到此报表"。
3. **`visual.json` 的 `visualType` 精确等于 `<visualName><GUID>`**，也就是 CustomVisuals 那个目录名（如 `bulletChartC2F42D2940444270A9C92188FCA9099A`）。少一段、多一段前缀（`bulletbulletChartC2F...`）都会让整个报表加载失败。

字段绑定按组件自己的 `capabilities.json` 里 `dataRoles[].name` 来填 `queryState` 的 key：

```json
"query": {"queryState": {
  "category": {"projections": [{"field": {"Column": {"Expression": {"SourceRef": {"Entity": "门店"}}, "Property": "门店"}},
                                "queryRef": "门店.门店", "nativeQueryRef": "门店"}]}
}}
```

度量值用 `"Measure"` 包，列用 `"Column"` 包，两者不能混。

## 给组件配置格式属性（`visual.objects`）

想让组件按你要的方式排版，光给够空间不够，还得把参数写进 `visual.objects`。这里有三条实测出来的硬规则，写错任何一条都会**静默失效**（不报错，组件照旧用默认值）：

```json
"objects": {
  "layout": [{"properties": {
    "columns":    {"expr": {"Literal": {"Value": "5D"}}},      // 数字必须带 D 后缀
    "imageRatio": {"expr": {"Literal": {"Value": "'0.75'"}}},  // 枚举必须带单引号
    "showRank":   {"expr": {"Literal": {"Value": "true"}}}     // 布尔裸写，不能加引号
  }}]
}
```

1. **数字必须带 `D` 后缀**。写 `"5"` 会被忽略，参数保持默认值——表现为"我明明设了 5 列，却还是自动排"。写成 `"5D"` 才生效。
2. **枚举值带单引号**（`"'0.75'"`），**布尔值裸写**（`"true"`）。把布尔写成 `"'true'"` 等于传了个字符串。
3. **自定义组件的 `objects` 不要带 `selector`**。`selector` 是原生视觉对象（如 `cardVisual` 的多值卡）的用法；给自定义组件加 `{"selector": {"id": "default"}}` 会导致整块 `objects` 不被应用。

参数不生效时，怎么确认是"没送到"还是"送了但值不对"？**设一个极端的值试试**：比如把 `columns` 从 5 改成 3，如果画面真变成 3 列，说明通路是好的、问题在取值；如果纹丝不动，就是格式写错了。

组件的可配项和默认值，直接读它的 `capabilities.json`（`objects` 里每张卡有哪些属性、枚举有哪些可选值）和 `src/settings.ts`（默认值）。比如 imageCards 的 `columns` 默认 0（自动）、`minWidth` 默认 140（自动排时按这个算列数）——所以想要固定列数又不想踩坑，可以同时设 `columns` 和 `minWidth` 双保险。

另外注意**比例类参数的参照系**：imageCards 的 `imageRatio` 是相对**卡片宽度**算图片高度的（1=正方形、0.75=4:3）。列数越少卡片越宽，图片就越高，宽卡片配大 ratio 会把文字区挤没。列数和 ratio 要一起调，不是各调各的。

## 模型侧五个硬约束

这些会让**刷新或加载**失败（不是骨架问题），症状常常是误导性的报错。

1. **ID 列类型必须和源数据一致**。建表前先采样看几行：`S01`/`P01` 这种是文本，M 里写 `Int64.Type` 会把转换失败的值静默变成 null，然后一端键列报空白值。改成 `type text` + TMDL `dataType: string`。
2. **度量值名不能与该表已有列名重复**。比如 `目标` 表里有 `目标销售额` 列，就不能再建同名度量值——Desktop 会弹「无法创建"目标销售额"度量值，因为已存在同名的列」。要么改度量值名，要么把度量值放独立的度量值表。建度量值前先把目标表的列名列出来比对一遍。
3. **计算表不能指定 columns**，列由 DAX 表达式派生。MCP 离线建的表在 TMDL 里没有列定义，得手补。
4. **一对一关系必须 `bothDirections`**，单方向会被 Desktop 拒绝。
5. **维度表键列加 `isKey` + `isNullable: false`**，让约束在加载期就暴露。

另外：所有 `.tmdl` / `.json` / `.pbip` / `.pbir` / `.pbism` 必须是 **UTF-8 无 BOM**。PowerShell 的 `Set-Content -Encoding UTF8` 会加 BOM，Desktop 会报 `Only text with UTF8 encoding without BOM is supported`。改文件用 Python 的 `Path.write_text(..., encoding="utf-8")` 更安全。

## 验证：分两段，别跳

**先模型后报表**，顺序反了会浪费大量时间（模型没通时，任何"图表格式问题"的诊断都是错方向）。

模型段：MCP 连上 Desktop 活实例 → `RefreshWithXMLA` → 用 DAX 把合计和从源文件独立算的数字对一遍。

```dax
EVALUATE ROW("销售额", [销售额], "行数", COUNTROWS('销售明细'), "门店数", DISTINCTCOUNT('销售明细'[门店ID]))
```

报表段：Desktop 打开 → **没有弹窗**才算过。弹"无法加载报表"就是骨架或 visual.json 有问题，先跑 `scripts/check_pbip.py` 定位，别去调图表格式。

最后按一次 Ctrl+S，让 Desktop 生成 `.pbi/cache.abf`——有这个缓存，用户下次打开直接见数，不用手动刷新。保存后 Desktop 会把 schema 版本往上抬（如 report 3.3.0→3.4.0、visualContainer 2.9.0→2.15.0），这是正常的，**不要改回旧版本**。

## 布局：组件"渲染出来了"不等于"看得清"

接入正确只保证组件能画，画得清不清楚取决于给它的空间。自定义组件普遍需要最小可用尺寸，低于这个尺寸就会出现标签重叠、格子糊成一片、图片卡片只剩彩色条——看上去像组件坏了，其实是尺寸不够。

**先定画布，再排组件。** 画布尺寸别随手拍：不同宽高比会连锁影响组件可用空间和编辑体验。

| 场景 | 画布 | 说明 |
|---|---|---|
| **默认** | **1920×1080**（16:9） | 本项目默认。发布、投影、嵌入大屏都是这个比例，1280×720 只是它的等比缩小版 |
| 小屏/轻量编辑 | 1280×720（16:9） | 同比例的一半，1080p 编辑器能整页显示不用滚动；适合快速试版 |

**统一用 16:9**。这样 1280 ↔ 1920 之间可以等比缩放，布局不用重排。一旦用了 1280×760、1440×1100 这类"谁也不挨着"的尺寸，既不能等比投大屏，也说不清依据是什么。

注意 1920×1080 的代价：1080p 屏幕的编辑器可视区约 1390 逻辑像素宽，放不下 1920，编辑时要靠滚动或收起右侧字段面板。这是有意的取舍——**按交付尺寸设计，不要按编辑器窗口尺寸设计**。判断渲染是否正常，用单页截图或「视图 → 实际大小」，别把"窗口看不全"误当成"布局放不下"。

按经验给每个组件留够：

| 组件 | 最小建议尺寸 | 低于这个会怎样 |
|---|---|---|
| 日历热力图 | 高 ≥ 300（一年 53 列 × 7 行） | 月份/星期标签重叠成"月月月月" |
| 排名变化图 | 高 ≥ 320、宽 ≥ 700 | X 轴时间标签挤成一串 |
| 图片卡片墙 | 单卡高 ≥ 150，整体高 ≥ 380 | 图片被压成条，只剩编号可见 |
| 哑铃图 / 子弹图 / 帕累托 / 玫瑰 / 华夫饼 | 高 ≥ 300、宽 ≥ 400 | 类别名重叠、数值标签消失 |

组件多的时候**宁可分页**，也别把 8 个塞进一页，否则每个都被压到最小尺寸以下，截图一看"全是坏的"，实际全是好的。1280×720 一页放 2–4 个组件比较舒服；8 个组件建议分 3 页。

另外注意：判断组件是否正常，别只看"能不能一眼看全整页"。编辑器可视区 = 屏幕分辨率 − 左侧导航 − 右侧字段面板，所以 1280×720 的页面在 1080p 全屏下能完整显示（可视区约 1390 宽），但当窗口没最大化、或在分辨率更小的屏上操作时，可视区可能只有 1100 出头，右边一列会被裁掉——**看起来像布局放不下，其实只是窗口不够宽**。

遇到这种情况，把窗口最大化、或收起右侧字段面板、或点「视图 → 实际大小」，再判断。不要因为截图看不全就反复改布局尺寸，那会把本来正确的布局改坏。

## 先跑校验脚本

`scripts/check_pbip.py <项目目录>` 一次查完这些：

- 骨架文件是否齐全
- 所有文本文件有没有 BOM
- `CustomVisuals/` 里的组件是否都在 `report.json` 注册了
- `visual.json` 的 `visualType` 是否和注册的 guid 对得上
- `pages.json` 的 `pageOrder` 是否覆盖所有页面目录
- 自定义组件的 `queryState` role 名是否存在于它的 `capabilities.json`

在打开 Desktop 之前跑一遍，能省掉大部分"重启→看弹窗→猜错因"的循环。

## 症状速查

| 报错 / 现象 | 真因 |
|---|---|
| `Cannot find file 'report.json'` | `definition/report.json` 缺失 |
| `Property 'schema' has not been defined` | `.pbip` 里多写了 `schema` |
| `Missing version` | `definition.pbir` 不是 `version: "4.0"` |
| `Expected '$schema' property ... to follow patterns` | `.platform` 字段名写成 `schema`，或版本不是 2.0.0 |
| `Property '$schema' is invalid ... older format` | `definition.pbir` 用了带 `$schema` 的新格式 |
| 「无法加载报表」+ 空页面能开 | 组件没在 `resourcePackages` 注册 / `visualType` 拼错 |
| 「未将对象引用设置到对象的实例」 | 同上；也可能 `queryState` 用了不存在的 role（如 `cardVisual` 用 `Values`，实际是 `Data`） |
| 「键列包含空白值」 | ID 列类型转换失败变 null（源数据是文本却写了 Int64） |
| 「因为已存在同名的列」 | 度量值名和同表列名撞了，改名或另建度量值表 |
| `Only text with UTF8 encoding without BOM` | 文件被写入了 BOM |
| 一对一关系报 CrossFilterDirection | 要改成 `bothDirections` |
| 自定义视觉对象提示 add it to this report first | 只在 CustomVisuals 解压，没在 report.json 注册 |
| 页面看不见 | 没加进 `pages.json` 的 `pageOrder` |
| 组件能出图但标签重叠、图片只剩色条 | 给的尺寸低于组件最小可用尺寸，分页或放大，不是组件坏了 |
| 设了 `objects` 参数但画面没变 | 数字缺 `D` 后缀 / 布尔带了引号 / 自定义组件加了 `selector`，三种都会静默失效 |
| 卡片墙图片把文字挤没了 | `imageRatio` 相对卡宽算高度，列少卡宽时要把 ratio 调小 |

## 更细的参考

`powerbi-report-cli` skill 的 `references/authoring-part-04.md` 有一张更完整的 PBIR 反模式表（颜色 selector、cardVisual 角色、textbox 高度、PowerShell JSON 编辑等）。遇到具体视觉对象的格式问题时去查那两张表，不要重新试错。

模型层（M 表达式、关系、DAX 口径、文化属性）看 `powerbi-dataset-pbip`；这个 skill 只管"怎么把两边拼成能打开的项目"。
