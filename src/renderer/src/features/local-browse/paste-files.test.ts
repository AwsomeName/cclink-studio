import { it, expect } from 'vitest'
import { classifyPaste } from './paste-files'
it('separates real documents from screenshots and ignores duplicate disk entries', () => {
  const pdf = new File(['a'], '报价单.pdf')
  const shot = new File(['b'], 'shot.png', { type: 'image/png' })
  const invalid = new File(['/tmp/fake'], 'fake.txt')
  expect(
    classifyPaste([pdf, pdf, shot, invalid], (file) => (file === pdf ? '/tmp/报价单.pdf' : '')),
  ).toEqual({
    paths: ['/tmp/报价单.pdf'],
    files: [shot],
    errors: [expect.stringContaining('fake.txt')],
  })
  expect(classifyPaste(Array(21).fill(pdf), () => '/tmp/f').paths).toEqual([])
})
