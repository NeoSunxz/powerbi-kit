#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
校验一个 PBIP 项目是否具备被 Power BI Desktop 打开的完整条件。

用法：
    python check_pbip.py <项目目录或 .pbip 文件>

检查项：
  1. 骨架文件是否齐全
  2. 所有文本文件是否 UTF-8 无 BOM
  3. CustomVisuals/ 里的组件是否都在 report.json 的 resourcePackages 注册
  4. visual.json 的 visualType 是否等于已注册的 <名字><GUID>
  5. visual.json 的 queryState role 名是否存在于该组件的 capabilities
  6. pages.json 的 pageOrder 是否覆盖所有页面目录
  7. 一对一关系是否 bothDirections
  8. model.tmdl 的 culture 是否排在所有 ref table 之前

退出码：0 = 全部通过（可有警告），1 = 存在会阻止打开的问题。
只依赖标准库。
"""
import json
import re
import sys
from pathlib import Path

OK, WARN, FAIL = "OK  ", "WARN", "FAIL"
rows = []

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass


def add(level, msg):
    rows.append((level, msg))


def read_json(p):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        add(FAIL, f"{p.name} 不是合法 JSON：{e}")
        return None


def main(target):
    p = Path(target).resolve()
    root = p.parent if p.is_file() else p
    pbips = sorted(root.glob("*.pbip"))
    if not pbips:
        print(f"[FAIL] 在 {root} 找不到 .pbip 文件")
        return 1
    pbip = pbips[0]
    print(f"PBIP: {pbip}\n")

    # ---------- 1. 骨架文件 ----------
    rpt_name = None
    j = read_json(pbip)
    if j:
        try:
            rpt_name = j["artifacts"][0]["report"]["path"]
        except Exception:
            add(FAIL, ".pbip 的 artifacts[0].report.path 缺失")
        if "schema" in j:
            add(FAIL, ".pbip 里有 schema 字段 —— Desktop 会报 Property 'schema' has not been defined，删掉")
    if not rpt_name:
        print_report()
        return 1

    report = root / rpt_name
    model = next((d for d in root.glob("*.SemanticModel")), None)
    required = [
        report / ".platform",
        report / "definition.pbir",
        report / "definition" / "version.json",
        report / "definition" / "report.json",
        report / "definition" / "pages" / "pages.json",
    ]
    if model:
        required += [model / ".platform", model / "definition.pbism",
                     model / "definition" / "model.tmdl", model / "definition" / "relationships.tmdl"]
    else:
        add(FAIL, "找不到 *.SemanticModel 目录")
    missing = [f for f in required if not f.exists()]
    if missing:
        for m in missing:
            add(FAIL, f"骨架文件缺失：{m.relative_to(root)}")
    else:
        add(OK, f"骨架文件齐全（{len(required)} 个）")

    # ---------- 2. BOM ----------
    exts = {".json", ".tmdl", ".pbip", ".pbir", ".pbism"}
    bom = [f for f in root.rglob("*")
           if f.is_file() and f.suffix.lower() in exts and f.read_bytes().startswith(b"\xef\xbb\xbf")]
    if bom:
        for f in bom[:8]:
            add(FAIL, f"有 BOM：{f.relative_to(root)} —— Desktop 报 Only text with UTF8 encoding without BOM is supported")
        if len(bom) > 8:
            add(FAIL, f"...还有 {len(bom) - 8} 个文件有 BOM")
    else:
        add(OK, "所有文本文件无 BOM")

    # ---------- 3. 组件注册 ----------
    report_json = read_json(report / "definition" / "report.json") if (report / "definition" / "report.json").exists() else None
    registered = {}
    if report_json:
        for pkg in report_json.get("resourcePackages", []):
            if pkg.get("type") == "CustomVisual":
                registered[pkg["name"]] = pkg["name"]
    cv_dir = report / "CustomVisuals"
    on_disk = {d.name for d in cv_dir.iterdir() if d.is_dir()} if cv_dir.exists() else set()
    if on_disk:
        unreg = on_disk - set(registered)
        if unreg:
            for g in sorted(unreg):
                add(FAIL, f"组件只在 CustomVisuals 解压、没在 report.json 注册：{g[:24]}... —— Desktop 提示 add it to this report first")
        extra = set(registered) - on_disk
        if extra:
            for g in sorted(extra):
                add(WARN, f"report.json 注册了但 CustomVisuals 里没有：{g[:24]}...")
        if not unreg and not extra:
            add(OK, f"{len(on_disk)} 个自定义组件全部完成解压 + 注册")
    elif registered:
        add(FAIL, "report.json 注册了组件，但 CustomVisuals 目录不存在")

    # ---------- 4/5. visual.json ----------
    pages_dir = report / "definition" / "pages"
    custom_types = set(registered)
    vis_count = 0
    for vf in pages_dir.rglob("visual.json"):
        vj = read_json(vf)
        if not vj:
            continue
        vis_count += 1
        vtype = vj.get("visual", {}).get("visualType", "")
        rel = vf.relative_to(pages_dir)
        # 自定义组件的 visualType 必须精确等于 CustomVisuals 的目录名（目录名 = 名字+GUID）
        expected = on_disk | custom_types
        if vtype in expected:
            pkg_json = cv_dir / vtype / "resources" / f"{vtype}.pbiviz.json"
            if pkg_json.exists():
                pj = read_json(pkg_json)
                roles = {r["name"] for r in (pj or {}).get("capabilities", {}).get("dataRoles", [])}
                qs = set((vj.get("visual", {}).get("query") or {}).get("queryState", {}).keys())
                bad = qs - roles
                if bad:
                    add(FAIL, f"{rel}: role {sorted(bad)} 不存在于该组件（可用：{sorted(roles)}）")
                elif qs:
                    add(OK, f"{vtype[:18]}… role {sorted(qs)} 正确")
        elif any(g in vtype for g in expected):
            add(FAIL, f"{rel}: visualType={vtype[:44]} 包含 GUID 但不等于目录名 —— 多写了前缀，"
                      f"应为 {next(g for g in expected if g in vtype)}")
        elif not vtype:
            add(FAIL, f"{rel}: visualType 为空")
        else:
            # 原生视觉对象：卡片的唯一数据 role 是 Data（Values/Fields 是旧版 card 的，用错会整页打不开）
            qs = set((vj.get("visual", {}).get("query") or {}).get("queryState", {}).keys())
            if vtype == "cardVisual" and qs and qs != {"Data"}:
                add(FAIL, f"{rel}: cardVisual 的 role 是 {sorted(qs)}，应为 ['Data'] —— "
                          f"用 Values/Fields 会让 Desktop 报「未将对象引用设置到对象的实例」")
            elif vtype == "cardVisual" and qs == {"Data"}:
                add(OK, "cardVisual role 正确（Data）")

    # ---------- 6. pages.json ----------
    pages_json = read_json(pages_dir / "pages.json") if (pages_dir / "pages.json").exists() else None
    if pages_json:
        order = set(pages_json.get("pageOrder", []))
        dirs = {d.name for d in pages_dir.iterdir() if d.is_dir()}
        missing_pages = dirs - order
        if missing_pages:
            for d in sorted(missing_pages):
                add(FAIL, f"页面目录 {d} 没加进 pages.json 的 pageOrder —— Desktop 里看不见")
        active = pages_json.get("activePageName")
        if active and active not in order:
            add(FAIL, f"activePageName={active} 不在 pageOrder 里")
        if not missing_pages:
            add(OK, f"pages.json 覆盖全部 {len(dirs)} 个页面")

    # ---------- 7/8. 模型侧 ----------
    if model:
        rel_file = model / "definition" / "relationships.tmdl"
        if rel_file.exists():
            txt = rel_file.read_text(encoding="utf-8")
            bad_11 = []
            for block in re.split(r"\n(?=relationship )", txt):
                if "fromCardinality: one" in block and "toCardinality: one" in block:
                    if "bothDirections" not in block:
                        name = block.strip().splitlines()[0]
                        bad_11.append(name)
            if bad_11:
                for n in bad_11:
                    add(FAIL, f"一对一关系缺 bothDirections：{n[:60]}")
            else:
                add(OK, "一对一关系方向正确")
        model_tmdl = model / "definition" / "model.tmdl"
        if model_tmdl.exists():
            body = model_tmdl.read_text(encoding="utf-8")
            lines = body.splitlines()
            ref_idx = next((i for i, l in enumerate(lines) if l.startswith("ref table")), len(lines))
            late = [l.strip() for l in lines[ref_idx:] if re.match(r"\s*(culture|sourceQueryCulture|collation):", l)]
            if late:
                add(FAIL, f"model.tmdl 的 {late} 出现在 ref table 之后 —— 会报 PFE_TM_DDL_MODIFIED_CULTURE...")
            else:
                add(OK, "model.tmdl 属性顺序正确")

        # 度量值名不能与同表列名重复（Desktop 报「因为已存在同名的列」）
        tables_dir = model / "definition" / "tables"
        clashes = []
        if tables_dir.exists():
            for tf in tables_dir.glob("*.tmdl"):
                txt = tf.read_text(encoding="utf-8")
                cols = {m.group(1).strip("'") for m in re.finditer(r"(?m)^\tcolumn (.+?)\s*$", txt)}
                meas = {m.group(1).strip().strip("'") for m in re.finditer(r"(?m)^\tmeasure (.+?) = ", txt)}
                for n in cols & meas:
                    clashes.append(f"{tf.stem}[{n}]")
        if clashes:
            for c in clashes:
                add(FAIL, f"同表列名与度量值撞名：{c} —— Desktop 报「因为已存在同名的列」")
        else:
            add(OK, "无度量值/列名冲突")

        cache = model / ".pbi" / "cache.abf"
        if cache.exists():
            add(OK, "有 .pbi/cache.abf，用户打开即见数")
        else:
            add(WARN, "没有 .pbi/cache.abf —— 用户首次打开需手动刷新才有数据")

    print(f"共扫描 {vis_count} 个 visual.json\n")
    return print_report()


def print_report():
    for level, msg in rows:
        print(f"[{level}] {msg}")
    fails = sum(1 for lv, _ in rows if lv == FAIL)
    warns = sum(1 for lv, _ in rows if lv == WARN)
    print()
    if fails:
        print(f"结论：有 {fails} 个问题会导致 Desktop 打不开或组件不显示，先修这些再打开。")
        return 1
    print(f"结论：结构检查通过（{warns} 个警告）。可以尝试用 Desktop 打开。")
    return 0


if __name__ == "__main__":
    if len(sys.argv) < 2:
        print(__doc__)
        sys.exit(2)
    sys.exit(main(sys.argv[1]))
