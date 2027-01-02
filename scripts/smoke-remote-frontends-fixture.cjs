// The isolated app still uses its real file source, IPC, change journal and document guest.
// eslint-disable-next-line @typescript-eslint/no-require-imports -- Electron smoke fixture
const { webContents } = require('electron')
module.exports = (runtime) => {
  const root = '/demo'
  const entries = [
    {
      kind: 'html',
      path: 'index.html',
      name: '欢迎页',
      id: '438b7c26-b4ff-4177-aa73-506260f6b225',
    },
    {
      kind: 'url',
      name: '本站',
      url: 'http://127.0.0.1/',
      id: '4c3b17d3-eb32-43c0-a77f-a42ccd6b5041',
    },
  ]
  const files = {
    '/demo/index.html':
      '<link rel="stylesheet" href="page.css"><body><img src="dot.png"><script src="page.js"></script></body>',
    '/demo/page.css': 'body { color: rgb(30, 40, 50) }',
    '/demo/page.js': 'document.body.dataset.ran="yes"',
    '/demo/dot.png': Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      'base64',
    ),
  }
  const save = () => {
    files['/demo/.cclink-studio/frontends.json'] =
      JSON.stringify({ version: 1, entries }, null, 2) + '\n'
  }
  save()
  const provider = runtime.codexHostRemoteProvider
  Object.assign(provider, {
    getStatus: async (ref) => ({
      ref,
      state: 'online',
      compatibility: 'compatible',
      capabilities: {
        file: { tree: true, read: true },
        agent: { session: true, stream: true },
        shell: { pty: false },
      },
    }),
    listFileTree: async ({ path = root }) => {
      const names = new Set(
        Object.keys(files)
          .filter((p) => p.startsWith(path + '/'))
          .map((p) => p.slice(path.length + 1).split('/')[0]),
      )
      const children = [...names].map((name) => ({
        name,
        path: path + '/' + name,
        type: path + '/' + name in files ? 'file' : 'directory',
      }))
      return { success: true, tree: { path, type: 'directory', children } }
    },
    stat: async (_ref, path) =>
      path in files ? { version: '1', size: Buffer.byteLength(files[path]) } : null,
    readDocumentAsset: async (_ref, path) => (path in files ? Buffer.from(files[path]) : null),
    preview: async (_ref, path) => ({ kind: 'text', text: files[path], complete: true }),
    readFile: async ({ path }) => ({
      success: path in files,
      file: { path, content: files[path], complete: true },
    }),
  })
  return async (action, value) => {
    if (action === 'site') {
      entries[1].url = value
      save()
      return true
    }
    if (action === 'reorder') {
      entries.push(entries.shift())
      save()
      return true
    }
    if (action === 'rename') {
      entries[0].name = '新首页'
      save()
      return true
    }
    if (action === 'preview') {
      const guest = webContents
        .getAllWebContents()
        .find((w) => w.getURL().startsWith('studio-document://'))
      return (
        guest &&
        !guest.isLoading() &&
        guest.executeJavaScript(
          'document.body?.dataset.ran==="yes" && document.images[0].naturalWidth===1 && getComputedStyle(document.body).color==="rgb(30, 40, 50)"',
        )
      )
    }
  }
}
