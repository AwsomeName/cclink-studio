#!/usr/bin/env node
/**
 * Builds the single-file official article-publishing adapter pack (pack.cjs + manifest.json)
 * using esbuild with keepNames: false and target: node22 so Playwright page.evaluate()
 * serialization stays intact. Optionally signs manifest.json with Ed25519 (manifest.sig).
 */
import { createHash, createPrivateKey, generateKeyPairSync, sign } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'

const require = createRequire(import.meta.url)
const rootDir = resolve(import.meta.dirname, '..')

function parseArg(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : null
}

function hasFlag(name) {
  return process.argv.includes(name)
}

function loadEsbuild() {
  const viteEntry = require.resolve('vite', { paths: [rootDir] })
  return createRequire(viteEntry)('esbuild')
}

async function main() {
  const outDirArg = parseArg('--out-dir')
  if (!outDirArg) {
    throw new Error('缺少必需参数：--out-dir <输出目录>')
  }
  const outDir = resolve(outDirArg)
  const version = parseArg('--version') ?? '0.1.0-dev'
  const minHostVersion = parseArg('--min-host-version') ?? undefined
  const keyId = parseArg('--key-id') ?? 'dev-ephemeral-1'
  const signKeyPath = parseArg('--sign-key')
  const useEphemeralKey = hasFlag('--ephemeral-dev-key')

  await mkdir(outDir, { recursive: true })
  const entryName = 'pack.cjs'
  const entryOut = resolve(outDir, entryName)

  const esbuild = loadEsbuild()
  await esbuild.build({
    entryPoints: [resolve(rootDir, 'src/main/article-publishing/platforms/index.ts')],
    outfile: entryOut,
    bundle: true,
    format: 'cjs',
    platform: 'node',
    target: 'node22',
    minify: true,
    keepNames: false,
    external: ['playwright-core'],
  })

  const entryBytes = await readFile(entryOut)
  const entrySha256 = createHash('sha256').update(entryBytes).digest('hex')
  const manifest = {
    schemaVersion: 1,
    packId: 'cclink-article-publishing-official-pack',
    version,
    apiVersion: 1,
    ...(minHostVersion ? { minHostVersion } : {}),
    platforms: ['bilibili', 'toutiao', 'weibo', 'jike', 'juejin', 'zhihu', 'csdn'],
    entry: entryName,
    entrySha256,
    builtAt: new Date().toISOString(),
    keyId,
  }
  const manifestBytes = Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, 'utf8')
  await writeFile(resolve(outDir, 'manifest.json'), manifestBytes)

  let signed = false
  let publicKeyOut = null
  if (signKeyPath || useEphemeralKey) {
    let privateKeyPem
    if (signKeyPath) {
      privateKeyPem = await readFile(resolve(signKeyPath), 'utf8')
    } else {
      const pair = generateKeyPairSync('ed25519')
      privateKeyPem = pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
      const publicKeyPem = pair.publicKey.export({ type: 'spki', format: 'pem' }).toString()
      publicKeyOut = resolve(outDir, 'public-key.pem')
      await writeFile(publicKeyOut, publicKeyPem, 'utf8')
    }
    const signature = sign(null, manifestBytes, createPrivateKey(privateKeyPem)).toString('base64')
    await writeFile(resolve(outDir, 'manifest.sig'), `${signature}\n`, 'utf8')
    signed = true
  }

  console.log(
    JSON.stringify(
      {
        outDir,
        entry: entryName,
        entryBytes: entryBytes.length,
        entrySha256,
        version,
        keyId,
        signed,
        ...(publicKeyOut ? { publicKeyOut } : {}),
      },
      null,
      2,
    ),
  )
}

main().catch((error) => {
  console.error('[build-article-publishing-pack] failed:', error)
  process.exit(1)
})
