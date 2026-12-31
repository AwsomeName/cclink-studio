import { expect, it } from 'vitest'
import {
  assessLife,
  benchData,
  benchHistory,
  benchTag,
  parseForces,
  validateBench,
  type BenchData,
} from '../../../shared/cad/cable-bench'

const data: BenchData = {
  batch: 'A',
  condition: '室温，导体断路',
  sample: 'A01',
  end: 'B',
  unit: 'mN',
  instrument: 'F1',
  checked: true,
  range: 2,
  limit: 0.75,
  limitSource: '试验要求',
  target: 30000,
  readings: '0,70,60\n40,860,580\n50,700,670\n90,90,80',
  trials:
    'A01,12000,失效,断路\nA02,20000,未失效\nA03,24500,失效\nA04,36000,失效\nA05,40000,未失效\nA06,48000,未失效',
}
it('preserves directional samples, units and repeated rounds including negative travel', () => {
  const { force } = validateBench(data, 90)
  expect(force?.issues).toEqual([])
  expect(force?.peak).toMatchObject({ angle: 40, force: 0.86, direction: 'close' })
  expect(force?.over).toHaveLength(1)
  expect(force?.directional.map((p) => p.force)).toEqual([0.86, 0.67])
  expect(parseForces('40\t580\t\r\n', 90, 'mN')[0]).toMatchObject({ close: 0.58, open: null })
  expect(() => parseForces('\t40\t580\t620', 90, 'mN')).toThrow(/角度/)
  const run = validateBench(
    { ...data, readings: '-90,600,750\n0,400,550\n0,800,950,2,10:40\n-90,100,180,2' },
    -90,
  )
  expect(run.force?.peak).toMatchObject({
    direction: 'open',
    round: '2',
    time: '10:40',
    force: 0.95,
  })
  expect(run.force?.over).toHaveLength(2)
})
it('flags saturation, partial sweeps, missing basis and incomplete calibration', () => {
  const { force } = validateBench(
    { ...data, limitSource: '', checked: false, range: 0.86, readings: '40,860,' },
    90,
  )
  expect(force?.issues).toHaveLength(5)
  expect(force?.points[0].open).toBeNull()
  expect(validateBench({ ...data, range: null, limit: null }, 90).force?.issues).toHaveLength(2)
  expect(validateBench({ ...data, trials: '' }, 90).life).toBeNull()
  expect(validateBench({ ...data, readings: '', sample: '' }, 90).force).toBeNull()
})
it('rejects malformed measurements, duplicate evidence and unsupported units', () => {
  for (const input of [
    '0,0,0\n0,1,1',
    '-20,1,1',
    '91,1,1',
    '0,NaN,20',
    '0,-1,1',
    '0,,',
    '0,0,1,2,3,4',
    '0,1,2\n'.repeat(501),
  ])
    expect(() => parseForces(input, 90, 'N')).toThrow()
  for (const trials of ['A,23,失效\nA,24,未失效', 'A,1.2,失效', 'A,4,通过'])
    expect(() => assessLife({ ...data, trials })).toThrow()
  expect(benchData.safeParse({ ...data, unit: 'kg' }).success).toBe(false)
  expect(() => validateBench({ ...data, sample: '' }, 90)).toThrow(/编号/)
  expect(() => validateBench({ ...data, readings: '', trials: '' }, 90)).toThrow(/至少/)
  expect(benchHistory([{ text: benchTag + '{}' }])).toEqual([])
})
it('censors withdrawals at the last observation, including failures tied with stops', () => {
  const life = assessLife(data)
  expect(life?.target).toEqual({ failed: 2, stopped: 1, reached: 3, observed: 3, survival: 0.625 })
  expect(life?.median).toBe(36000)
  const tied = assessLife({
    ...data,
    trials: 'A,30,未失效\nB,30,失效\nC,2,待复核,夹具异常',
    target: 30,
  })
  expect(tied?.target).toEqual({ failed: 1, stopped: 0, reached: 1, observed: 2, survival: 0.5 })
  expect(tied?.median).toBe(30)
  expect(tied?.review).toBe(1)
})
it('does not extrapolate beyond tested cycles or invent failures', () => {
  expect(assessLife({ ...data, target: 50000 })?.target?.survival).toBeNull()
  for (const trials of ['A,45000,未失效', 'B,60000,待复核']) {
    const life = assessLife({ ...data, trials })
    expect(life?.median).toBeNull()
    expect(life?.target?.survival).toBeNull()
  }
})
