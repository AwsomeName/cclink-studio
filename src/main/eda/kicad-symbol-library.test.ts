import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { KicadSymbolLibraries } from './kicad-symbol-library'

let dir: string
const library = (name: string, filename = 'opamp') =>
  `(lib (name "${name}")(type "KiCad")(uri "\${KIPRJMOD}/${filename}.kicad_sym"))`
const configure = (...items: string[]) =>
  writeFile(join(dir, 'sym-lib-table'), '(sym_lib_table ' + items.join(' ') + ')')

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'studio-symbol-search-'))
  await writeFile(
    join(dir, 'opamp.kicad_sym'),
    '(kicad_symbol_lib (symbol "LM358" (property "Reference" "U")))',
  )
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

it('can search for the exact symbol identifier displayed by the palette', async () => {
  await configure(library('Analog'))
  const service = new KicadSymbolLibraries(async () => [])
  expect(await service.search(dir, 'Analog:LM358')).toMatchObject([{ libId: 'Analog:LM358' }])
})
it('updates the identifier after renaming a project library without touching the symbol file', async () => {
  const service = new KicadSymbolLibraries(async () => [])
  await configure(library('Old'))
  expect(await service.search(dir, 'LM358')).toMatchObject([{ libId: 'Old:LM358' }])
  await configure(library('New'))
  const [entry] = await service.search(dir, 'LM358')
  expect(entry.libId).toBe('New:LM358')
  expect((await service.getSymbol(dir, entry.libId)).entry).toEqual(entry)
})
it('keeps usable matches when a sibling library file is missing', async () => {
  const service = new KicadSymbolLibraries(async () => [])
  await configure(library('Unavailable', 'missing'), library('Analog'))
  expect(await service.search(dir, 'LM358')).toMatchObject([{ libId: 'Analog:LM358' }])
  await configure(library('Unavailable', 'missing'))
  await expect(service.search(dir, 'LM358')).rejects.toThrow()
})
