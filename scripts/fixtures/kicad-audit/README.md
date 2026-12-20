# KiCad 编辑审计样本

这些合成板来自 Studio 在 `90de558b` 上的编辑审计，参照版本为 KiCad 10.0.8。测试只向临时副本写入。

- `contacts.csv` 对应 `matrix-1` 到 `matrix-4`。按板号和网络名识别样本。KiCad 和各提交列中 1 表示未连接，0 表示连通。每块板单独执行 DRC，避免报告截断。
- `zone-matrix.csv` 对应 `zone-matrix`。同一组 32 个样本分别读取原填充和 KiCad 重新填充的副本。两轮按相同网络名对比。
- `arc-routes.csv` 按板、模式、起点和线宽区分 48 项。另两块圆弧板复用相邻目录 `kicad-editing-regressions` 的 `arc-walk` 和 `arc-across`。0.15 mm 需要明确报线宽违规，其余组合必须实际落线，并保持锁定铜件原文。
- `*-before` 是操作前的输入。`*-after` 保存历史错误结果，用来验证原缺陷仍可由飞线或 DRC 识别。它们不是期望输出。另有 `lock-tangent`、`zone-offset`、`zone-gap`、`lock-matrix` 和单网压力板 `gnd-640`。

在仓库根目录设好 `KICAD_CLI` 后运行以下命令。

```sh
pnpm exec vitest run --maxWorkers=1 src/main/eda/kicad-audit.test.ts src/main/eda/kicad-document-service.test.ts
node scripts/kicad-audit-smoke.mjs
node scripts/kicad-board-perf-smoke.mjs
```

`fixed` 表示基线错而当前正确，`added` 表示基线正确而当前错，`remaining` 表示基线和当前都错。后两项必须为零，新增偏差不能用已修复项抵消。覆铜两轮和不同规则下的重复验证不重复计入样本总数。
