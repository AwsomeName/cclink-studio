/** 等待当前步骤结束。失败时由调用方汇总，未提供收集器时直接记录。 */
export async function runShutdownStep(
  label: string,
  cleanup: () => void | Promise<void>,
  failures?: Error[],
): Promise<boolean> {
  try {
    await cleanup()
    return true
  } catch (error) {
    if (failures) failures.push(new Error(label, { cause: error }))
    else console.warn(`[CCLink Studio] ${label} 清理出错:`, error)
    return false
  }
}
