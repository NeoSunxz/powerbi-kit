# -*- coding: utf-8 -*-
"""复现 glm 踩过的 5 个坑，验证 check_pbip.py 每一个都能抓出来。"""
import json, shutil, subprocess, sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding='utf-8', errors='replace')
except Exception:
    pass

PY = sys.executable
CHECK = Path(__file__).resolve().parent / "check_pbip.py"
SRC = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else Path.cwd()
WORK = SRC.parent / "_checker_test_tmp"
report = WORK / "CoffeeKitDesign.Report"
pages = report / "definition" / "pages"


def scenario(name, mutate):
    shutil.rmtree(WORK, ignore_errors=True)
    shutil.copytree(SRC, WORK, ignore=shutil.ignore_patterns(".pbi"))
    mutate()
    r = subprocess.run([PY, str(CHECK), str(WORK)], capture_output=True, text=True,
                       encoding="utf-8", errors="replace")
    hits = [l for l in r.stdout.splitlines() if l.startswith("[FAIL]")]
    ok = r.returncode == 1
    print(f"\n{'=' * 72}\n场景：{name}")
    print(f"  退出码 {r.returncode}   {'=> CAUGHT' if ok else '=> MISSED'}")
    for h in hits[:2]:
        print(f"    {h[:160]}")
    return ok


def kill_registration():
    p = report / "definition" / "report.json"
    j = json.loads(p.read_text(encoding="utf-8"))
    j["resourcePackages"] = [x for x in j["resourcePackages"]
                             if x["type"] != "CustomVisual" or not x["name"].startswith("dumbbell")]
    p.write_text(json.dumps(j, indent=2, ensure_ascii=False), encoding="utf-8")


def bad_visualtype():
    for vf in pages.rglob("visual.json"):
        j = json.loads(vf.read_text(encoding="utf-8"))
        vt = j["visual"]["visualType"]
        if vt.startswith("bulletChart"):
            j["visual"]["visualType"] = "bullet" + vt
            vf.write_text(json.dumps(j, indent=2, ensure_ascii=False), encoding="utf-8")
            return


def add_bom():
    p = pages / "pages.json"
    p.write_bytes(b"\xef\xbb\xbf" + p.read_bytes())


def drop_page():
    p = pages / "pages.json"
    j = json.loads(p.read_text(encoding="utf-8"))
    j["pageOrder"] = [x for x in j["pageOrder"] if x != "p3extra0000000000001"]
    p.write_text(json.dumps(j, indent=2, ensure_ascii=False), encoding="utf-8")


def bad_role():
    for vf in pages.rglob("visual.json"):
        j = json.loads(vf.read_text(encoding="utf-8"))
        if j["visual"]["visualType"] == "cardVisual":
            qs = j["visual"]["query"]["queryState"]
            if "Data" in qs:
                qs["Values"] = qs.pop("Data")
                vf.write_text(json.dumps(j, indent=2, ensure_ascii=False), encoding="utf-8")
                return


def main():
    results = [
        scenario("组件只在 CustomVisuals 解压、没在 report.json 注册", kill_registration),
        scenario("visualType 多写一层前缀 bulletbulletChart…", bad_visualtype),
        scenario("文件被写入 UTF-8 BOM", add_bom),
        scenario("页面没加进 pages.json 的 pageOrder", drop_page),
        scenario("原生卡片用了 role=Values（实际是 Data）", bad_role),
    ]
    print(f"\n{'=' * 72}")
    print(f"结果：{sum(results)}/{len(results)} 个历史故障被脚本识别")
    shutil.rmtree(WORK, ignore_errors=True)


if __name__ == "__main__":
    main()
