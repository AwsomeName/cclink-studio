// Offline responses only. Studio owns dispatch, permissions, verification, edits to the ledger and merge.
const { join, basename } = process.getBuiltinModule('node:path')
const { appendFileSync, writeFileSync } = process.getBuiltinModule('node:fs')
const assert = process.getBuiltinModule('node:assert/strict')
module.exports = (input, cwd) => {
  const line = input.split('\n').find((x) => x.startsWith('{"soul":'))
  const trace = (value) => appendFileSync(join(process.env.CODEX_HOME, 'trace'), value + '\n')
  if (line) {
    const { ledger, evidence, instruction } = JSON.parse(line)
    const stepId = ledger.match(/^- \[ \] (\S+)/m)?.[1] ?? 'S1'
    const compound = ledger.includes('复合修复')
    const description = compound
      ? '核对基线'
      : ledger.includes('熔断测试')
        ? '重复失败'
        : '等待接管'
    const plan = [{ kind: 'session', mode: 'readonly', id: 'S1', description }]
    if (compound)
      plan.push({ kind: 'session', mode: 'worktree', id: 'S2', description: '第一次修改' })
    trace('decide ' + stepId)
    if (instruction === '暂停等待核对')
      return JSON.stringify({
        action: 'escalate_to_user',
        reason: '请核对现场',
        options: ['继续', '放弃'],
      })
    if (evidence)
      return JSON.stringify(
        evidence.ok
          ? { action: 'advance_or_complete', stepId, summary: '终态已核验' }
          : { action: 'steer_retry', stepId, instruction: compound ? '纠偏修改' : '重复失败' },
      )
    return JSON.stringify({
      action: 'dispatch_session',
      stepId,
      mode: 'readonly',
      instruction: description,
      ...(!ledger.includes('kind=session') ? { plan } : {}),
    })
  }
  if (input.includes('等待接管')) {
    trace('hold')
    return new Promise(() => {})
  }
  if (input.includes('第一次修改') || input.includes('纠偏修改')) {
    assert.match(basename(cwd), /^bot-worktree-/)
    writeFileSync(join(cwd, 'sum.js'), input.includes('纠偏修改') ? 'fixed\n' : 'wrong\n')
  }
  trace('worker')
  return '工作已返回'
}
