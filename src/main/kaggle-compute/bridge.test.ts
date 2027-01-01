import { it, vi, expect } from 'vitest'
import { cliBridge } from './bridge'
vi.mock('../hosts/host-service', () => ({ findExecutable: () => '/usr/bin/python3' }))
vi.mock('../cloud-compute/python', () => ({
  computeInterpreter: async () => ({ python: '/usr/bin/python3', executable: '/usr/bin/python3' }),
  computeEnvironment: () => ({ HOME: '/nonexistent' }),
}))
// Real pipe, isolated interpreter, no credentials or Kaggle network calls.
vi.mock('./bridge.py?raw', async (importOriginal) => {
  const { default: source } = await importOriginal<{ default: string }>()
  return {
    default: source.replace(
      '    if op == "stage":',
      `    if op == "createDataset":
        before_upload()
        if q.get("pause"):
            time.sleep(2)
        before_write()
        before_write()
        return True
    if op == "push":
        before_write()
        return 7
    if op == "stage":`,
    ),
  }
})
it.runIf(process.platform === 'darwin')(
  'requires the host handshake in the production pipe',
  async () => {
    const call = cliBridge(() => false)
    const signal = new AbortController().signal
    const q = { id: 'studio-kg-' + 'a'.repeat(24) }
    const deny = vi.fn(() => {
      throw Error('denied')
    })
    await expect(call('push', q, signal, undefined, deny)).rejects.toMatchObject({
      message: 'denied',
      unsubmitted: true,
    })
    expect(deny).toHaveBeenCalledOnce()
    const allow = vi.fn()
    await expect(call('push', q, signal, undefined, allow)).resolves.toBe(7)
    expect(allow).toHaveBeenCalledOnce()
    const abort = new AbortController()
    const upload = vi.fn(() => {
      setImmediate(() => abort.abort())
    })
    await expect(
      call('createDataset', { ...q, pause: true }, abort.signal, undefined, upload),
    ).rejects.toMatchObject({
      message: 'Kaggle 请求中断',
      unsubmitted: true,
    })
    expect(upload).toHaveBeenCalledOnce()
    const retry = vi
      .fn()
      .mockImplementationOnce(() => {})
      .mockImplementationOnce(() => {})
      .mockImplementation(deny)
    const receipt = vi.fn(async () => {})
    const result = call('createDataset', q, signal, undefined, retry, receipt)
    await expect(result).rejects.toThrow('denied')
    await expect(result).rejects.not.toHaveProperty('unsubmitted')
    expect(receipt).toHaveBeenCalledOnce()
    expect(retry).toHaveBeenCalledTimes(3)
  },
)
