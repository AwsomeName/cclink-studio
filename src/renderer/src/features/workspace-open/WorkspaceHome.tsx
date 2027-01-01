import { PersonalAppHome } from '../personal-app/PersonalAppHome'
import { DriveSummary } from '../cloud-storage/DriveSummary'
import { StudioHome } from './StudioHome'
import { CompanyWorkbench } from '../company-workspace/CompanyWorkbench'
import { PersonalDiaryHome } from '../space-views/PersonalDiaryHome'
import { useTabStore } from '../../stores/tab-store'
import { useWorkspaceStore } from '../../stores/workspace-store'
import { useFsStore } from '../../stores/fs-store'
import { useRemoteProjectName } from './project-name'
import { useFixedSpacesStore } from './fixed-spaces-store'
import { workspaceRefKey } from '@shared/workspace-ref'
import './fixed-spaces.css'
import '../space-views/diary.css'

export async function createPersonalNote(): Promise<void> {
  const { activeWorkspaceRef: ref, generation } = useWorkspaceStore.getState()
  if (ref.kind !== 'local') throw new Error('请先打开本地工作空间')
  const directory = `${ref.path}/笔记`
  await window.cclinkStudio.fs.mkdir(directory)
  if (useWorkspaceStore.getState().generation !== generation) return
  const title = `笔记-${crypto.randomUUID().slice(0, 8)}.md`
  const filePath = `${directory}/${title}`
  await window.cclinkStudio.fs.createFile(filePath)
  if (useWorkspaceStore.getState().generation !== generation) return
  useTabStore.getState().openTab({ type: 'editor', title, filePath, workspaceRef: ref, icon: '📄' })
  await useFsStore.getState().refreshWorkspace()
}

export function WorkspaceHome(): React.ReactElement {
  const snapshot = useWorkspaceStore((s) => s.settingsSnapshot)
  const ref = useWorkspaceStore((s) => s.activeWorkspaceRef)
  const refName = useRemoteProjectName(ref)
  const personal = useFixedSpacesStore((s) => s.spaces?.personal)
  const generation = useWorkspaceStore((s) => s.generation)
  const firstUse = useFixedSpacesStore((s) => s.firstUse)
  // Do not mount today's editor or create tasks while a confirmed restore is in progress.
  if (firstUse && ref.kind === 'local' && personal?.workspacePath === ref.path) return <></>
  const key = workspaceRefKey(ref)
  if (ref.kind === 'global') return <></>
  if (ref.kind === 'local' && snapshot?.settings.type === 'company')
    return (
      <div className="project-home-shell">
        {snapshot.error && <p role="alert">{snapshot.error}</p>}
        <CompanyWorkbench
          key={key}
          tab={{
            id: 'company-home',
            type: 'company-workspace',
            title: '总览',
            icon: '司',
            workspaceRef: ref,
          }}
        />
      </div>
    )
  if (
    snapshot?.settings.type === 'diary' ||
    (ref.kind === 'local' &&
      personal?.workspacePath === ref.path &&
      (!snapshot || !personal.diaryRootConfirmed))
  )
    return (
      <div className="project-home-shell">
        {ref.kind === 'local' &&
        personal?.workspacePath === ref.path &&
        personal.diaryRootConfirmed &&
        !snapshot?.error ? (
          <PersonalAppHome key={key} workspacePath={ref.path} />
        ) : (
          <div className="workspace-home personal-workspace-home">
            {snapshot?.error && <p role="alert">{snapshot.error}</p>}
            <PersonalDiaryHome key={key} />
          </div>
        )}
      </div>
    )
  return (
    <div className="project-home-shell">
      {ref.kind === 'local' && <DriveSummary key={key + ':' + generation} root={ref.path} />}
      <StudioHome
        key={key + ':' + generation}
        workspace={ref}
        name={snapshot?.settings.name ?? refName}
        settingsError={
          ref.kind === 'local' && snapshot?.workspacePath === ref.path
            ? snapshot.status === 'unavailable'
              ? '无法读取项目设置，请检查配置文件。'
              : snapshot.error
            : undefined
        }
        electronics={snapshot?.settings.type === 'electronics'}
      />
    </div>
  )
}
