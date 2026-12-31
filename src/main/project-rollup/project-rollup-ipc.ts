import { projectRollupIpcContracts } from '../../shared/ipc/project-rollup-contract'
import {
  registerTrustedIpcContract,
  type TrustedRendererGuard,
} from '../ipc/trusted-renderer-guard'
import type { ProjectRollupService } from './project-rollup-service'
export function registerProjectRollupIpc(
  service: ProjectRollupService,
  guard: TrustedRendererGuard,
) {
  registerTrustedIpcContract(projectRollupIpcContracts.getView, guard, (_event, input) =>
    service.getView(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.run, guard, (_event, input) =>
    service.run(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.cancel, guard, (_event, input) =>
    service.cancel(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.apply, guard, (_event, input) =>
    service.apply(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.discard, guard, (_event, input) =>
    service.discard(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.undo, guard, (_event, input) =>
    service.undo(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.adoptPlan, guard, (_event, input) =>
    service.adoptPlan(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.place, guard, (_event, input) =>
    service.place(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.retryArchive, guard, (_event, input) =>
    service.retryArchive(input),
  )
  registerTrustedIpcContract(projectRollupIpcContracts.saveSettings, guard, (_event, input) =>
    service.saveSettings(input),
  )
}
