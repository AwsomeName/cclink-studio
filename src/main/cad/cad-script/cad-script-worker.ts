import { parentPort, workerData } from 'node:worker_threads'
import { runCadScript, type CadScriptJob } from './runner'

import { FORM_PHASE_CPU_MS, formPhases, type FormPhase } from './form-phases'

const job = workerData as CadScriptJob

async function run() {
  if (job.design?.kind !== 'formBuild' || job.code) return runCadScript(job)
  // The main process enforces the wall deadline even inside a blocked WASM
  // call. Reject an over-budget result before reporting progress or success.
  let phase: FormPhase = job.design.form.rise ? formPhases[0] : '开槽及槽底核对'
  let start = process.threadCpuUsage()
  function checkBudget() {
    const { user, system } = process.threadCpuUsage(start)
    if ((user + system) / 1000 > FORM_PHASE_CPU_MS)
      throw Error('「' + phase + '」计算超过 ' + FORM_PHASE_CPU_MS / 1000 + ' 秒，请缩小选区')
  }
  const result = await runCadScript(job, (next) => {
    checkBudget()
    phase = next
    start = process.threadCpuUsage()
    parentPort?.postMessage(phase)
  })
  if (result.ok) checkBudget()
  return result
}

void run().then(
  (result) => parentPort?.postMessage(result),
  (error: unknown) => parentPort?.postMessage({ ok: false, message: String(error), logs: [] }),
)
