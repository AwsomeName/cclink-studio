# KiCad 示例工程（测试素材）

KiCad 原生编辑器（ADR 0054）的真实应用验收和性能验收使用的三个工程，原样取自 KiCad 10.0.8
macOS 安装包的 `demos/` 目录，未做修改。验收脚本只在临时目录里改它们的副本。

| 工程                         | 规模                                                    | 用于                                       | 来源与许可                                                                                                                                                                          |
| ---------------------------- | ------------------------------------------------------- | ------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pic_programmer/`            | 原理图 2 个文件，电路板 0.6 MB                          | 原理图编辑、电路板摆放与从原理图更新的验收 | KiCad 自带示例，CC BY-SA 4.0（见 KiCad 源码仓库 [`LICENSE.README`](https://gitlab.com/kicad/code/kicad/-/blob/master/LICENSE.README) 中 “All the demo files provided in demos/\*”） |
| `video/`                     | 原理图 8 个文件，电路板 5.8 MB，四层                    | 性能验收（中等规模板）                     | 同上，CC BY-SA 4.0                                                                                                                                                                  |
| `jetson-agx-thor-baseboard/` | 原理图 17 个文件，电路板 85 MB（压缩存放），1125 个封装 | 性能验收（KiCad 示例中最大的板）、内存提示 | Antmicro 为 NVIDIA Jetson AGX Thor 模块设计的开源底板，© Antmicro，Apache-2.0（见目录内 `LICENSE`、`README.md`）                                                                    |

## 使用

不带参数时，下列脚本默认使用本目录（`kicad-schematic-design-smoke.mjs` 和 `kicad-board-routing-smoke.mjs` 从空白文件开始，不需要示例工程）：

```bash
node scripts/kicad-schematic-editor-smoke.mjs
node scripts/kicad-board-editor-smoke.mjs
node scripts/kicad-board-perf-smoke.mjs
```

都需要本机装有 KiCad 10（`kicad-cli`）。`kicad-pcb-parity.test.ts`、`kicad-netlist-parity.test.ts`
和 `kicad-pcb-incremental.test.ts` 的全量对照仍用 `KICAD_DEMOS` 指向 KiCad 安装包里完整的
`demos/` 目录（18 个工程，约 340 MB，不放进仓库）；指向本目录时只跑这三个工程。

## 注意

- `jetson-agx-thor-baseboard.kicad_pcb` 原文件 85 MB，仓库里存的是 brotli 压缩版
  `jetson-agx-thor-baseboard.kicad_pcb.br`（9.6 MB，解压后与原文件逐字节一致）。性能验收脚本
  在临时副本里自动解压。要在 KiCad 或 Studio 里直接打开这块板，先解压：

  ```bash
  node -e "const z=require('zlib'),fs=require('fs');const f='scripts/fixtures/kicad-demos/jetson-agx-thor-baseboard/jetson-agx-thor-baseboard.kicad_pcb';fs.writeFileSync(f,z.brotliDecompressSync(fs.readFileSync(f+'.br')))"
  ```

  解压出的 `.kicad_pcb` 已在 `.gitignore` 中，不会被误提交。

- 这些文件不进入 Studio 安装包（`electron-builder.yml` 只打包 `out/**` 等运行时文件）。
- 再分发或修改这些工程时遵守各自的许可：CC BY-SA 4.0 需署名并以相同许可发布修改版；
  Apache-2.0 需保留版权与许可声明。
