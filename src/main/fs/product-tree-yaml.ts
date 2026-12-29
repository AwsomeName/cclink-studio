import { isDeepStrictEqual } from 'node:util'
import { isAlias, isMap, isNode, isScalar, isSeq, parseDocument, visit, type Document } from 'yaml'
import { readRegularTextStrict } from './product-fs-guard'
import { MAX_YAML_BYTES } from './product-scan'
import type { ProductTreeChange } from './product-tree-change'

function comments(doc: Document) {
  const values: (string | null | undefined)[] = [doc.commentBefore, doc.comment]
  visit(doc, (_, node) => {
    if (isAlias(node) || (isNode(node) && node.anchor))
      throw Error('含 YAML 别名或锚点，不能保证无损更新')
    if (isNode(node)) values.push(node.commentBefore, node.comment)
  })
  return values.filter(Boolean).sort()
}

function parse(text: string, path: string) {
  const doc = parseDocument(text, { intAsBigInt: true })
  if (doc.errors.length || doc.warnings.length || !isMap(doc.contents) || text.includes('\uFFFD'))
    throw Error(path + ' 无法无损解析 YAML，请检查格式、重复键或编码')
  return doc
}

export async function editYaml(
  workspace: string,
  change: ProductTreeChange,
  path: string,
  update: (doc: Document) => void,
  target = path,
) {
  const revision = await change.revision(path)
  const parts = path.split('/')
  const text = await readRegularTextStrict(workspace, parts.slice(0, -1), parts.at(-1)!)
  if (text === null) throw Error('缺少 ' + path)
  const doc = parse(text, path)
  const before = comments(doc)
  const original = doc.toString({ lineWidth: 0 })
  update(doc)
  const next = doc.toString({ lineWidth: 0 })
  if (original === next && path === target) return
  const check = parse(next, path)
  if (!isDeepStrictEqual(before, comments(check)) || !isDeepStrictEqual(doc.toJS(), check.toJS()))
    throw Error(path + ' 更新会改变注释或字段内容，已中止')
  if (Buffer.byteLength(next) > MAX_YAML_BYTES) throw Error(path + ' 更新后超出扫描上限')
  await change.write(target, next, path, revision)
}

export function adjustList(doc: Document, field: 'order' | 'screens', id: string, add: boolean) {
  if (!doc.has(field)) return
  const list = doc.get(field, true)
  if (field === 'order' && isScalar(list) && ['bigint', 'number'].includes(typeof list.value))
    return
  if (!isSeq(list) || list.items.some((item) => !isScalar(item) || typeof item.value !== 'string'))
    throw Error(field + ' 不是有效的标识列表，无法无损更新')
  const index = list.items.findIndex((item) => isScalar(item) && item.value === id)
  if (add && index < 0) list.add(doc.createNode(id))
  if (!add && index >= 0) list.delete(index)
}

export function rewriteIdentity(
  doc: Document,
  newId: string,
  lookup: (id: string, field: string) => string,
) {
  doc.set('id', newId)
  for (const field of [
    'parent',
    'featureId',
    'screenId',
    'sceneId',
    'parentId',
    'feature',
    'screen',
    'scene',
    'goto',
    'target',
    'reference',
    'ref',
    'screens',
    'order',
    'refs',
    'references',
  ]) {
    const node = doc.get(field, true)
    for (const item of isSeq(node) ? node.items : [node]) {
      const scalar = isMap(item) ? item.get('target', true) : item
      if (isScalar(scalar) && typeof scalar.value === 'string')
        scalar.value = lookup(scalar.value, field)
    }
  }
  const links = doc.get('askLinks', true)
  if (isMap(links))
    for (const { key } of links.items) {
      if (isScalar(key) && typeof key.value === 'string') key.value = lookup(key.value, 'screens')
    }
  const steps = doc.get('steps', true)
  if (isSeq(steps))
    visit(steps, {
      Pair: (_, { key, value }) => {
        if (
          isScalar(key) &&
          ['goto', 'screenId', 'target'].includes(String(key.value)) &&
          isScalar(value) &&
          typeof value.value === 'string'
        )
          value.value = lookup(value.value, String(key.value))
      },
    })
  for (const key of [
    'confirmed',
    'confirmation',
    'development',
    'signoff',
    'final',
    'finalMeta',
    'verifiedRevision',
  ])
    doc.delete(key)
}
