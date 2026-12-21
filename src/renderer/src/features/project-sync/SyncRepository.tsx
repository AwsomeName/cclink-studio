import { useState } from 'react'
import { copyTextToClipboard } from '../../utils/clipboard'

export function CopyRepository({
  address,
  verify,
}: {
  address: string
  verify?: () => Promise<boolean>
}) {
  const [hint, setHint] = useState('')
  const copy = async () => {
    try {
      if (verify && !(await verify())) {
        setHint('地址已变化，请重新核对')
        return
      }
      await copyTextToClipboard(address)
      setHint('已复制')
    } catch {
      setHint('复制失败，请核对地址')
    }
  }
  return (
    <button
      type="button"
      className="ds-link project-sync-link"
      title={address}
      disabled={!address}
      onClick={() => void copy()}
      onBlur={() => setHint('')}
    >
      {hint || '复制地址'}
    </button>
  )
}
