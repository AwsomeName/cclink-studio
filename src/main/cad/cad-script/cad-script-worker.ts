import { parentPort, workerData } from 'node:worker_threads'
import { runCadScript, type CadScriptJob } from './runner'

void runCadScript(workerData as CadScriptJob).then(
  (result) => parentPort?.postMessage(result),
  (error: unknown) => parentPort?.postMessage({ ok: false, message: String(error), logs: [] }),
)
