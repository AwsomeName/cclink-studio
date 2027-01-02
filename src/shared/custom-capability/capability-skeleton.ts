import { capabilityManifest, type CapabilityManifest } from './capability-schema'

export function manifestText(manifest: CapabilityManifest) {
  return JSON.stringify(manifest, null, 2) + '\n'
}

export function capabilitySkeleton(id: string, name: string, description?: string) {
  const manifest = capabilityManifest.parse({
    schemaVersion: 1,
    id,
    name,
    description,
    createdAt: new Date().toISOString(),
    data: [{ path: `data/${id}/*.json`, access: 'readwrite', list: true }],
  })
  return {
    'capability.json': manifestText(manifest),
    'instructions.md': `# 目标

# 数据位置与格式

项目内 data/${id}/ 目录下的 JSON 文件。

# 处理步骤

# 完成标准
`,
    'main.html': `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><title>自定义能力</title>
<style>body{font:14px system-ui;color-scheme:light dark;color:GrayText;display:grid;place-items:center;height:100vh;margin:0}</style>
</head><body><!-- 用户点击时可用 window.studioCapability.openFile('README.md') 在新标签中打开项目文件，远端只读。 --><p>在定制模式中描述你需要的界面。</p></body></html>
`,
  }
}
