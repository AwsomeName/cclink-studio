module.exports = (runtime) => {
  let mode = '',
    hits = 0,
    release
  const service = runtime.workspaceStateService
  const original = service.setActiveLocalWorkspace.bind(service)
  service.setActiveLocalWorkspace = async (...args) => {
    if (mode === 'deny') {
      hits++
      throw Error('test rejection')
    }
    const active = await original(...args)
    if (mode === 'pause') {
      hits++
      await new Promise((resolve) => {
        release = resolve
      })
    }
    return active
  }
  const settings = runtime.settingsService
  const write = settings.set.bind(settings)
  settings.set = async (patch, ...args) => {
    if (mode === 'disk' && 'startupWorkspaceTarget' in patch) {
      hits++
      throw Error('test preferences failure')
    }
    return write(patch, ...args)
  }
  return (action) => {
    if (action === 'release') {
      mode = ''
      release?.()
    } else if (action !== 'read') {
      mode = action
      hits = 0
    }
    return {
      main: service.getActiveLocalWorkspace().workspacePath,
      generation: service.getActivation().generation,
      hub: service.getFixedSpaces().hub?.workspacePath,
      files: runtime.fileService.getCurrentAccessRoot(),
      browser: runtime.browserManager.currentWorkspaceKey,
      hits,
    }
  }
}
