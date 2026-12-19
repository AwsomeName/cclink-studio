// Only the isolated smoke build defines this constant. No renderer, CLI, settings
// or environment override. All services in this process share the same selection.
declare const __STUDIO_ISOLATED_VIEW_AUTOMATION__: boolean
export const onDemandAutomation =
  typeof __STUDIO_ISOLATED_VIEW_AUTOMATION__ !== 'undefined' &&
  __STUDIO_ISOLATED_VIEW_AUTOMATION__ === true
