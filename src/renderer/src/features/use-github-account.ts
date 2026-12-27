import { useEffect, useState } from 'react'
import { useAppPageStore } from '../stores/app-page-store'

export function useGithubAccount() {
  const page = useAppPageStore((s) => s.page)
  const [account, set] = useState<{
    username: string
    generation?: string
    token: boolean
    gitAvailable?: boolean
    error?: string
  } | null>(null)
  useEffect(() => {
    let epoch = 0
    const load = () => {
      const request = ++epoch
      void window.cclinkStudio.gitBackup
        .getAccountStatus()
        .then((status) => {
          if (request !== epoch) return
          const username = status.username.trim()
          set({
            username,
            generation: status.generation,
            token: status.tokenConfigured && !!username,
            gitAvailable: status.gitAvailable,
            error: status.error,
          })
        })
        .catch(() => {
          if (request === epoch)
            set({ username: '', token: false, error: '暂时无法读取 GitHub 连接，请稍后重试。' })
        })
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      epoch++
      window.removeEventListener('focus', load)
    }
  }, [page])
  return account
}
