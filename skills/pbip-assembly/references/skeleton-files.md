# PBIP 骨架文件逐个模板

全部为 UTF-8 **无 BOM**。把 `<...>` 换成实际值。这些模板对应 Desktop 当前版本能直接打开的老格式；如果你手上有能打开的 PBIP，以它为准。

## `<项目名>.pbip`

```json
{
  "version": "1.0",
  "artifacts": [{ "report": { "path": "<项目名>.Report" } }],
  "settings": { "enableAutoRecovery": true }
}
```

不要加 `schema` 字段。

## `<项目名>.Report/.platform`

```json
{
  "$schema": "https://developer.microsoft.com/json-schemas/fabric/gitIntegration/platformProperties/2.0.0/schema.json",
  "metadata": { "type": "Report", "displayName": "<显示名>" },
  "config": { "version": "2.0", "logicalId": "<任意guid>" }
}
```

模型目录的同名文件，`metadata.type` 改成 `"SemanticModel"`，`logicalId` 用另一个 guid。

## `<项目名>.Report/definition.pbir`

```json
{
  "version": "4.0",
  "datasetReference": { "byPath": { "path": "../<项目名>.SemanticModel" } }
}
```

## `<项目名>.Report/definition/version.json`

```json
{
  "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/versionMetadata/1.0.0/schema.json",
  "version": "2.0.0"
}
```

## `<项目名>.Report/definition/report.json`

`resourcePackages` 是自定义组件能否显示的关键；`RegisteredResources` 那条放自定义主题。

```json
{
  "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/report/3.3.0/schema.json",
  "themeCollection": {},
  "objects": {
    "outspacePane": [{ "properties": { "expanded": { "expr": { "Literal": { "Value": "false" } } } } }]
  },
  "settings": { "useEnhancedTooltips": false },
  "resourcePackages": [
    {
      "name": "<组件guid>",
      "type": "CustomVisual",
      "items": [{ "name": "<组件guid>.pbiviz.json", "path": "<组件guid>.pbiviz.json", "type": "CustomVisualMetadata" }]
    },
    {
      "name": "RegisteredResources",
      "type": "RegisteredResources",
      "items": [{ "name": "<主题文件>.json", "path": "<主题文件>.json", "type": "CustomTheme" }]
    }
  ]
}
```

## `<项目名>.Report/definition/pages/pages.json`

`pageOrder` 里漏掉的页面在 Desktop 里看不见。

```json
{
  "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/pagesMetadata/1.0.0/schema.json",
  "pageOrder": ["<pageName1>", "<pageName2>"],
  "activePageName": "<pageName1>"
}
```

## `pages/<pageName>/page.json`

```json
{
  "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/page/2.0.0/schema.json",
  "name": "<pageName>",
  "displayName": "<页面标题>",
  "displayOption": "FitToPage",
  "width": 1440,
  "height": 1100,
  "objects": {
    "background": [{ "properties": { "color": { "solid": { "color": { "expr": { "Literal": { "Value": "'#EFEBE5'" } } } } } } }]
  }
}
```

页级 `background` 只支持 `color`/`image`/`transparency`，**没有 `show`**（写 `show` 会 schema 报错）。视觉对象的 `background` 才有 `show`。

## `pages/<pageName>/visuals/<20位hex>/visual.json`

自定义组件的 `visualType` = `<visualName><GUID>`，与 `CustomVisuals/` 目录名一致。

```json
{
  "$schema": "https://developer.microsoft.com/json-schemas/fabric/item/report/definition/visualContainer/2.9.0/schema.json",
  "name": "<20位hex>",
  "position": { "x": 32, "y": 88, "width": 680, "height": 440, "z": 1000, "tabOrder": 1000 },
  "visual": {
    "visualType": "<组件名><GUID>",
    "visualContainerObjects": {
      "background": [{ "properties": {
        "show": { "expr": { "Literal": { "Value": "true" } } },
        "color": { "solid": { "color": { "expr": { "Literal": { "Value": "'#FBF9F6'" } } } } },
        "transparency": { "expr": { "Literal": { "Value": "0D" } } }
      }}],
      "border": [{ "properties": {
        "show": { "expr": { "Literal": { "Value": "true" } } },
        "color": { "solid": { "color": { "expr": { "Literal": { "Value": "'#DED7CD'" } } } } },
        "radius": { "expr": { "Literal": { "Value": "12D" } } },
        "width": { "expr": { "Literal": { "Value": "1D" } } }
      }}],
      "padding": [{ "properties": {
        "top": { "expr": { "Literal": { "Value": "16D" } } },
        "bottom": { "expr": { "Literal": { "Value": "16D" } } },
        "left": { "expr": { "Literal": { "Value": "16D" } } },
        "right": { "expr": { "Literal": { "Value": "16D" } } }
      }}],
      "title": [{ "properties": {
        "show": { "expr": { "Literal": { "Value": "true" } } },
        "text": { "expr": { "Literal": { "Value": "'卡片标题'" } } },
        "fontSize": { "expr": { "Literal": { "Value": "15D" } } }
      }}]
    },
    "query": {
      "queryState": {
        "<roleName>": {
          "projections": [{
            "field": { "Column": { "Expression": { "SourceRef": { "Entity": "门店" } }, "Property": "门店" } },
            "queryRef": "门店.门店",
            "nativeQueryRef": "门店"
          }]
        }
      }
    },
    "objects": {}
  }
}
```

关键点：

- `<roleName>` 必须是该组件 `capabilities.json` 的 `dataRoles[].name`
- 度量值用 `{"Measure": {...}}`，列用 `{"Column": {...}}`；`queryRef` 是 `<表名>.<字段名>`，`nativeQueryRef` 是字段显示名
- 字面量格式：字符串 `"'文本'"`（外层单引号），小数 `"12.5D"`，整数 `"4L"`，布尔 `"true"`/`"false"`
- `visualContainerObjects` 必须在 `visual` 内部，和 `objects` 同级
- 原生卡片视觉对象的 role 是 `"Data"`，不是 `"Values"` 或 `"Fields"`

## `<项目名>.SemanticModel/definition.pbism`

```json
{ "version": "4.2", "settings": { "qnaEnabled": true } }
```

## `<项目名>.SemanticModel/definition/database.tmdl`

```
/// 说明
database
	compatibilityLevel: 1702
```

`database` 后面不跟名字。

## `<项目名>.SemanticModel/definition/model.tmdl`

```
model <模型名>
	culture: zh-CN
	defaultPowerBIDataSourceVersion: powerBI_V3
	discourageImplicitMeasures
	sourceQueryCulture: zh-CN
	dataAccessOptions
		legacyRedirects
		returnErrorValuesAsNull

annotation __PBI_TimeIntelligenceEnabled = 0

annotation PBI_QueryOrder = ["表1","表2"]

annotation PBI_ProTooling = ["MCP-PBIModeling","DevMode"]

ref table 表1
ref table 表2
```

`culture` / `sourceQueryCulture` 这类模型属性要写在**所有 ref table 之前**，顺序错了 Desktop 会报 `PFE_TM_DDL_MODIFIED_CULTURE_OR_COLLATION_AFTER_CHILDREN_CREATION`。

## `tables/<表>.tmdl`（M 表达式导入表）

```
table 表1
	lineageTag: <guid>

	column 门店ID
		dataType: string
		isKey
		isNullable: false
		lineageTag: <guid>
		sourceColumn: 门店ID

	column 销售额
		dataType: decimal
		lineageTag: <guid>
		summarizeBy: sum
		sourceColumn: 销售额

	partition 表1 = m
		mode: import
		source =
				let
				    源 = Csv.Document(File.Contents("C:\path\表1.csv"), [Delimiter=",", Encoding=65001, QuoteStyle=QuoteStyle.Csv]),
				    提升的标题 = Table.PromoteHeaders(源, [PromoteAllScalars=true]),
				    更改的类型 = Table.TransformColumnTypes(提升的标题, {{"门店ID", type text}, {"销售额", type number}})
				in
				    更改的类型
```

M 里的路径用**单反斜杠**（`"C:\path\x.csv"`）；JSON 层面（如用 MCP 建表时）才需要写成 `\\`。`Table.TransformColumnTypes` 里的类型必须和源数据真实类型一致——文本 ID 写成 `Int64.Type` 会静默变 null。

## `tables/<计算表>.tmdl`

计算表的列由 DAX 派生，MCP 导出的 TMDL 里通常没有 `column` 段，Desktop 加载后自己补；如果要立刻用，手写：

```
table 日期
	lineageTag: <guid>
	dataCategory: Time

	column 日期
		dataType: dateTime
		isUnique
		formatString: yyyy-MM-dd
		lineageTag: <guid>
		summarizeBy: none
		sourceColumn: 日期

	partition 日期 = m
		mode: import
		source =
				let
				    Days = List.Dates(#date(2024,1,1), 731, #duration(1,0,0,0)),
				    Dates = Table.FromColumns({Days}, type table [日期 = date])
				in
				    Dates
```

`dataCategory: Time` 就是「标记为日期表」在 TMDL 里的写法。

## `relationships.tmdl`

```
relationship '销售明细[门店ID] → 门店[门店ID]'
	fromColumn: 销售明细.门店ID
	toColumn: 门店.门店ID

relationship '产品图片[产品ID] → 产品[产品ID]'
	fromCardinality: one
	toCardinality: one
	fromColumn: 产品图片.产品ID
	toColumn: 产品.产品ID
	crossFilteringBehavior: bothDirections
```

一对一关系必须 `bothDirections`。
