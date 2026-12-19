import { join } from 'node:path'
import { readFile, writeFile } from 'node:fs/promises'
import { z } from 'zod'
import type { FormFrame, OuterForm } from '../../../shared/cad/outer-form'
import { blenderExecutable, runShapeTool } from './service'
import driver from './outer-form.py?raw'

const vector = z.tuple([z.number(), z.number(), z.number()])
const curves = z.strictObject({
  backend: z
    .string()
    .regex(/^[0-9.]+$/)
    .max(30),
  rows: z.array(z.array(vector).length(7)).length(5),
})

export async function shapeInBlender(
  dir: string,
  form: OuterForm,
  frame: FormFrame,
  signal: AbortSignal,
) {
  const binary = await blenderExecutable(signal)
  const script = join(dir, 'outer-form.py')
  await writeFile(script, driver)
  await writeFile(
    join(dir, 'form.json'),
    JSON.stringify({ form: { length: form.length, width: form.width, rise: form.rise }, frame }),
  )
  await runShapeTool(
    binary,
    [
      '--background',
      '--factory-startup',
      '--disable-autoexec',
      '--python-exit-code',
      '1',
      '--python',
      script,
      '--',
      dir,
    ],
    signal,
  )
  const result = curves.parse(JSON.parse(await readFile(join(dir, 'curves.json'), 'utf8')))
  for (const [i, row] of result.rows.entries()) {
    const y = ((i - 2) * form.width) / 4
    for (const [j, [x, v, z]] of row.entries()) {
      const rim = form.rise > 0 ? -0.12 : 0.12
      const level =
        frame.skin[i][j] +
        rim +
        (j >= 2 && j <= 4 ? (form.rise - rim) * (1 - ((i - 2) / 2) ** 2) ** 2 : 0)
      if (
        Math.abs(x - ((j - 3) * form.length) / 6) > 0.0001 ||
        Math.abs(v - y) > 0.0001 ||
        Math.abs(z - level) > 0.0001
      )
        throw Error('Blender 返回的控制点或尺度发生变化，已停止重建')
    }
  }
  return result
}
