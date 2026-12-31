import { bindIpcParser, ipcArgs } from './contract'
import { projectRollupIpc } from './project-rollup'
import { rollupCommands } from '../project-rollup'
import { z } from 'zod'
export const projectRollupIpcContracts = {
  getView: bindIpcParser(projectRollupIpc.getView, (args) =>
    ipcArgs(...z.tuple([rollupCommands.getView]).parse(args)),
  ),
  run: bindIpcParser(projectRollupIpc.run, (args) =>
    ipcArgs(...z.tuple([rollupCommands.run]).parse(args)),
  ),
  cancel: bindIpcParser(projectRollupIpc.cancel, (args) =>
    ipcArgs(...z.tuple([rollupCommands.cancel]).parse(args)),
  ),
  apply: bindIpcParser(projectRollupIpc.apply, (args) =>
    ipcArgs(...z.tuple([rollupCommands.apply]).parse(args)),
  ),
  discard: bindIpcParser(projectRollupIpc.discard, (args) =>
    ipcArgs(...z.tuple([rollupCommands.discard]).parse(args)),
  ),
  undo: bindIpcParser(projectRollupIpc.undo, (args) =>
    ipcArgs(...z.tuple([rollupCommands.undo]).parse(args)),
  ),
  adoptPlan: bindIpcParser(projectRollupIpc.adoptPlan, (args) =>
    ipcArgs(...z.tuple([rollupCommands.adoptPlan]).parse(args)),
  ),
  place: bindIpcParser(projectRollupIpc.place, (args) =>
    ipcArgs(...z.tuple([rollupCommands.place]).parse(args)),
  ),
  retryArchive: bindIpcParser(projectRollupIpc.retryArchive, (args) =>
    ipcArgs(...z.tuple([rollupCommands.retryArchive]).parse(args)),
  ),
  saveSettings: bindIpcParser(projectRollupIpc.saveSettings, (args) =>
    ipcArgs(...z.tuple([rollupCommands.saveSettings]).parse(args)),
  ),
}
