import { openPersonalSpace } from '../workspace-open/fixed-spaces-store'
import { NEEDS_MY_SPACE } from './bot-create'

/** Why 新建 Bot failed; when 我的空间 is missing, a way to set it up. */
export function BotCreateError({ message }: { message: string }) {
  if (!message) return null
  return (
    <small className="own-side-note" role="alert">
      {message}
      {message === NEEDS_MY_SPACE && (
        <button className="own-link" data-setup-my-space onClick={() => void openPersonalSpace()}>
          去设置我的空间
        </button>
      )}
    </small>
  )
}
