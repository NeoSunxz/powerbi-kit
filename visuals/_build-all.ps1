# 批量检查所有自定义视觉对象：npm ci -> tsc -> eslint -> 官方 validateVisual -> webpack 真实构建 -> 与 downloads/ 发布包比对
# 用法（仓库根目录）：powershell -NoProfile -ExecutionPolicy Bypass -File visuals\_build-all.ps1 [-SkipInstall]
# -SkipInstall：已有 node_modules 时跳过 npm ci
param([switch]$SkipInstall)
$ErrorActionPreference = "Continue"
$root = Split-Path -Parent $PSScriptRoot
$cache = "$env:TEMP\pbi-npm-cache"; New-Item -ItemType Directory -Force $cache | Out-Null
$env:npm_config_cache = $cache
$results = @()

# 直接驱动官方 powerbi-visuals-tools 的 VisualManager（和 pbiviz package 同一条链路），
# 用官方 --skipApi 开关跳过 API 版本探测：那个探测走 npm-list 子进程管道，在受限沙箱里会失败。
$buildScript = @'
const { default: VisualManager } = await import("powerbi-visuals-tools/lib/VisualManager.js");
const fs = await import("fs");
const opts = { devMode: false, minify: false, stats: true, skipApiCheck: true, pbivizFile: "pbiviz.json", generatePbiviz: true, generateResources: false };
const visual = await new VisualManager(process.cwd()).prepareVisual();
await visual.runLintValidation({ verbose: false, fix: false });
let validation = "OK";
try { await visual.validateVisual(true); } catch (e) { validation = "FAIL: " + e.message.split("\n")[0]; }
const mgr = await visual.initializeWebpack(opts);
await new Promise((resolve) => mgr.compiler.run((err, stats) => {
  const out = { validation };
  if (err) { out.fatal = err.message; resolve(out); return; }
  const info = stats.toJson({ all: false, errors: true, warnings: true, assets: true });
  out.assets = info.assets.filter(a => /\.(js|css)$/.test(a.name)).map(a => `${a.name}:${a.size}`).join(",");
  out.errors = info.errors.map(w => String(w.message || w).replace(/\s+/g, " ").slice(0, 300));
  out.warnings = info.warnings.map(w => String(w.message || w).replace(/\s+/g, " ").slice(0, 300));
  resolve(out);
})).then(r => { fs.writeFileSync(".tmp/build-result.json", JSON.stringify(r)); console.log("BUILD_RESULT_WRITTEN"); });
'@

foreach ($v in (Get-ChildItem "$root\visuals" -Directory | Sort-Object Name)) {
  $name = $v.Name
  Write-Output "################ $name ################"
  $row = [ordered]@{ visual = $name; install = "-"; tsc = "-"; eslint = "-"; validate = "-"; webpack = "-"; match = "-" }
  Push-Location $v.FullName
  try {
    if ($SkipInstall -and (Test-Path node_modules)) { $row.install = "ok(cached)" }
    else {
      npm ci --no-audit --no-fund --loglevel=error 2>&1 | Out-Null
      $row.install = if ($LASTEXITCODE -eq 0) { "ok" } else { "FAIL($LASTEXITCODE)" }
    }
    if ($row.install -notlike "ok*") { $results += [pscustomobject]$row; Pop-Location; continue }

    # 1) 源码类型检查（skipLibCheck：@types/node 新版需要 TS>=5.7，与项目锁定的 TS 5.5.4 不兼容，属依赖问题不算源码错误）
    $tscOut = npx tsc --noEmit -p tsconfig.json --skipLibCheck 2>&1
    $row.tsc = if ($LASTEXITCODE -eq 0) { "ok" } else { "FAIL: " + (($tscOut | Where-Object { $_ -match 'error TS' } | Select-Object -First 3) -join ' || ') }

    # 2) ESLint
    npx eslint . 2>&1 | Out-Null
    $row.eslint = if ($LASTEXITCODE -eq 0) { "ok" } else { "FAIL($LASTEXITCODE)" }

    # 3+4) 官方 validateVisual(capabilities/pbiviz schema) + webpack 真实构建
    New-Item -ItemType Directory -Force .tmp | Out-Null
    Set-Content -Path .tmp\batch-build.mjs -Value $buildScript -Encoding UTF8
    if (Test-Path .tmp\build-result.json) { Remove-Item .tmp\build-result.json }
    $bo = node .tmp\batch-build.mjs 2>&1
    $resFile = ".tmp\build-result.json"
    if (Test-Path $resFile) {
      $r = Get-Content $resFile -Raw | ConvertFrom-Json
      $row.validate = $r.validation
      $row.webpack = if ($r.fatal) { "FATAL: $($r.fatal)" } elseif (@($r.errors).Count -gt 0) { "FAIL: " + ($r.errors -join ' || ') } else { "ok" + $(if (@($r.warnings).Count) { " ($(@($r.warnings).Count) warn)" } else { "" }) }
    } else {
      $row.validate = "?"; $row.webpack = "FATAL: " + (($bo | Where-Object { $_ -match 'Error' } | Select-Object -First 2) -join ' | ')
    }

    # 5) 与 downloads/ 里发布包比对
    $pubMap = @{ bulletChart="bullet-chart"; bumpChart="bump-chart"; calendarHeatmap="calendar-heatmap"; dumbbell="dumbbell"; imageCards="image-cards"; paretoChart="pareto-chart"; roseChart="rose-chart"; waffle="waffle" }
    $pub = Join-Path $root "downloads\$($pubMap[$name]).pbiviz"
    $builtPbiviz = Get-ChildItem dist -Filter *.pbiviz -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($pub -and $builtPbiviz -and (Test-Path $pub)) {
      Add-Type -AssemblyName System.IO.Compression.FileSystem
      function Load($p) { $z=[IO.Compression.ZipFile]::OpenRead($p); $e=$z.Entries | Where-Object { $_.FullName -like 'resources/*.pbiviz.json' } | Select-Object -First 1; $rd=New-Object IO.StreamReader($e.Open()); $j=($rd.ReadToEnd()|ConvertFrom-Json); $rd.Close(); $z.Dispose(); $j }
      $b = Load $builtPbiviz.FullName; $p = Load $pub
      $capsEq = (($b.capabilities|ConvertTo-Json -Depth 50 -Compress) -eq ($p.capabilities|ConvertTo-Json -Depth 50 -Compress))
      $cssEq  = ($b.content.css -eq $p.content.css)
      $verEq  = ($b.visual.version -eq $p.visual.version)
      $row.match = "caps=$capsEq css=$cssEq ver=$($p.visual.version) jsLen built=$($b.content.js.Length) pub=$($p.content.js.Length)"
    } else { $row.match = "no dist or no published file" }
  } finally { Pop-Location }
  $results += [pscustomobject]$row
  $results | Format-Table -AutoSize -Wrap | Out-String -Width 250
}
$results | Export-Csv -Path "$PSScriptRoot\_build-results.csv" -NoTypeInformation -Encoding UTF8
Write-Output "DONE -> visuals\_build-results.csv"
