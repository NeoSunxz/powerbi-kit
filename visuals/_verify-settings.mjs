// 静态比对：settings.ts 里每个格式卡片/slice 的 name 是否都在 capabilities.json 的 objects 里有定义（反之亦然），
// 以及 dataViewMappings 引用的 role 名是否都在 dataRoles 里。用 TS 编译器读 AST，不加载运行时包。
// 用法（仓库根目录）：node visuals\_verify-settings.mjs visuals\<name>
// 说明：rose/waffle 会报 dataPoint.fill "settings.ts 里没有"——那是 update() 里按类别动态生成的取色器，属正常。
import fs from "fs";
import path from "path";
import { createRequire } from "node:module";

const dir = path.resolve(process.argv[2]);
const ts = createRequire(path.join(dir, "package.json"))("typescript");
const caps = JSON.parse(fs.readFileSync(path.join(dir, "capabilities.json"), "utf8"));
const objects = caps.objects || {};
const sf = ts.createSourceFile("settings.ts", fs.readFileSync(path.join(dir, "src", "settings.ts"), "utf8"), ts.ScriptTarget.Latest, true);

const problems = [];
const cardNames = [];

// 遍历 class X extends ...Card，收集 name = "..." 和 new formattingSettings.XXX({ name: "..." , ...})
const propName = (obj) => { const p = obj.properties.find(p => p.name && p.name.getText(sf).replace(/['"]/g, "") === "name"); return p && p.initializer && p.initializer.text; };
const sliceName = (call) => { const a = call.arguments && call.arguments[0]; return a && ts.isObjectLiteralExpression(a) ? propName(a) : undefined; };

sf.forEachChild(node => {
  if (!ts.isClassDeclaration(node) || !node.heritageClauses) return;
  const base = node.heritageClauses[0].types[0].expression.getText(sf);
  if (!/FormattingSettings(Composite|Group|Card|Model)$/.test(base)) return;
  let cardName;
  const slices = [];
  node.members.forEach(m => {
    if (!ts.isPropertyDeclaration(m) || !m.initializer) return;
    const init = m.initializer;
    // name: string = "colors"
    if (ts.isStringLiteral(init) && m.name.getText(sf) === "name") cardName = init.text;
    if (ts.isNewExpression(init)) {
      const cls = init.expression.getText(sf);
      // FontControl 这类 CompositeSlice：子项在 fontFamily/fontSize/bold 里
      if (/FontControl/.test(cls)) {
        const arg = init.arguments && init.arguments[0];
        if (arg && ts.isObjectLiteralExpression(arg)) arg.properties.forEach(p => { if (p.initializer && ts.isNewExpression(p.initializer)) { const n = sliceName(p.initializer); if (n) slices.push(n); } });
        return;
      }
      const n = sliceName(init); if (n) slices.push(n);
    }
  });
  if (!cardName) return;
  cardNames.push(cardName);
  const capCard = objects[cardName];
  if (!capCard) { problems.push(`card "${cardName}" 在 capabilities.objects 里不存在`); return; }
  const props = Object.keys(capCard.properties || {});
  const uniq = [...new Set(slices)];
  for (const s of uniq) if (!props.includes(s)) problems.push(`${cardName}.${s}  →  capabilities 里没有`);
  for (const p of props) if (!uniq.includes(p)) problems.push(`capabilities.${cardName}.${p}  →  settings.ts 里没有`);
});

// dataViewMappings 引用的 role 必须在 dataRoles 里
const roleNames = (caps.dataRoles || []).map(r => r.name);
for (const m of caps.dataViewMappings || []) {
  for (const c of m.conditions || []) for (const k of Object.keys(c)) if (!roleNames.includes(k)) problems.push(`conditions 引用未定义 role "${k}"`);
  const catIn = m.categorical?.categories?.for?.in; if (catIn && !roleNames.includes(catIn)) problems.push(`categories.for.in="${catIn}" 未定义`);
  for (const v of m.categorical?.values?.select || []) { const b = v.bind?.to; if (b && !roleNames.includes(b)) problems.push(`values.bind.to="${b}" 未定义`); }
  for (const v of m.categorical?.values?.select || []) { const b = v.for?.in; if (b && !roleNames.includes(b)) problems.push(`values.for.in="${b}" 未定义`); }
  for (const r of m.table?.rows?.select || []) { const f = r.for?.in; if (f && !roleNames.includes(f)) problems.push(`table.rows.for.in="${f}" 未定义`); }
}
// 每个 role 至少被一处用到
for (const r of roleNames) {
  const used = JSON.stringify(caps.dataViewMappings).includes(`"${r}"`);
  if (!used) problems.push(`role "${r}" 定义了但 dataViewMappings 没用`);
}
console.log(`${path.basename(dir).padEnd(16)} cards=[${cardNames.join(",")}]  ${problems.length ? "问题: " + problems.join(" | ") : "OK"}`);
