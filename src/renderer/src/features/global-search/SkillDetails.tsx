import type { SkillListing } from '@shared/mcp-directory'
import type { skillCatalog } from '@shared/skills/catalog'
import { useAgentStore } from '../../stores/agent-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { selectedProjectConversation } from '../agent-conversations/project-conversations'
import { visitConversation } from '../agent-conversations/visit-conversation'
import { installAgentSkill } from '../agent-skills/use-agent-skills'

type Perform = (action: () => void | Promise<void>, leave?: boolean) => Promise<void>
type OpenUrl = (url: string, title: string) => Promise<void>
type Conversation = NonNullable<ReturnType<typeof selectedProjectConversation>>

export function CommunitySkillDetail({
  item,
  perform,
  openUrl,
}: {
  item: SkillListing
  perform: Perform
  openUrl: OpenUrl
}) {
  return (
    <>
      <p>来源　skills.sh · {item.repo}</p>
      <p>安装量　{item.installs?.toLocaleString() ?? '未提供'}　·　开源许可未核实</p>
      <p>请在来源页核对作者、许可和使用要求。查看详情不会安装或挂载技能。</p>
      <button
        className="gs-primary"
        onClick={() => void perform(() => openUrl('https://skills.sh/' + item.id, item.label))}
      >
        查看 skills.sh 原页 ↗
      </button>
      <button
        className="gs-link"
        onClick={() => void perform(() => openUrl('https://github.com/' + item.repo, item.repo))}
      >
        查看 GitHub 仓库 ↗
      </button>
    </>
  )
}

export function StudioSkillDetail({
  skill,
  target,
  installed,
  mounted,
  busy,
  perform,
  openUrl,
}: {
  skill: (typeof skillCatalog)[number]
  target?: Conversation
  installed: boolean
  mounted: boolean
  busy: boolean
  perform: Perform
  openUrl: OpenUrl
}) {
  const { skillId, version } = skill
  async function toggleMount() {
    const state = useAgentStore.getState()
    const { activeWorkspaceRef } = useWorkspaceStore.getState()
    if (!target || target.id !== selectedProjectConversation(state, activeWorkspaceRef)?.id)
      throw Error('当前会话已切换')
    const change = mounted ? state.removeMountedSkill : state.addMountedSkill
    if (!(await change({ skillId, version }, target.id))) throw Error('未能保存会话配置')
  }
  return (
    <>
      <p>{skill.description}</p>
      <p>
        来源
        <button
          className="gs-link"
          onClick={() =>
            void perform(() =>
              openUrl(
                'https://github.com/AwsomeName/cclink-studio/tree/main/src/shared/skills/' +
                  skillId,
                skill.label,
              ),
            )
          }
        >
          CCLink Studio ↗
        </button>
        　GPL-3.0-only · v{version}
      </p>
      <p>需要　{skill.tools}</p>
      <pre>{skill.markdown}</pre>
      <p>
        {installed ? '已安装' : '随 Studio 提供，安装到本机'} ·{' '}
        {target ? '当前会话「' + target.title + '」' : '请先打开本地项目的普通会话'}
        。挂载后下次发送时生效。
      </p>
      {!installed ? (
        <button
          className="gs-primary"
          disabled={busy}
          onClick={() => void perform(() => installAgentSkill(skillId), false)}
        >
          安装到本机
        </button>
      ) : (
        <>
          <button
            className="gs-primary"
            disabled={busy || !target || target.loading}
            onClick={() => void perform(toggleMount, false)}
          >
            {mounted ? '从当前会话移除' : '挂载到当前会话'}
          </button>
          {target && (
            <button
              className="gs-link"
              onClick={() => void perform(() => visitConversation(target.id))}
            >
              查看当前会话
            </button>
          )}
        </>
      )}
    </>
  )
}
