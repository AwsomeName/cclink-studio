export function claudeUsageLimit(info: unknown) {
  if (!info || typeof info !== 'object') return false
  const event = info as Record<string, unknown>
  return (
    event.status === 'rejected' &&
    !event.isUsingOverage &&
    !event.overageInUse &&
    event.overageStatus !== 'allowed' &&
    event.overageStatus !== 'allowed_warning' &&
    (event.errorCode === 'credits_required' ||
      ['five_hour', 'seven_day', 'seven_day_opus', 'seven_day_sonnet'].includes(
        String(event.rateLimitType),
      ))
  )
}
export function needsQuotaReview(o?: import('./types').AgentSendOptions) {
  return (
    !o?.interactiveLocalMessage ||
    !!(
      o.ownerExecutionId ||
      o.ownerSession ||
      (o.ownerExternalInput && !(o.onlyImageAttachments && o.images?.length)) ||
      o.workTaskPolicy ||
      o.scheduledTaskPolicy ||
      o.articlePublishingPolicy ||
      o.imageResearchPolicy ||
      o.machineAccess ||
      o.allowedTools ||
      o.disableBuiltinTools ||
      o.forceVisibleBrowser ||
      o.resourceContext?.mountedResourceIds.length
    )
  )
}
