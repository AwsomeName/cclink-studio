import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { z } from 'zod'
import { windowSourceId } from '../../shared/ipc/local-capture'

const run = promisify(execFile)
const info = z.object({
  id: z.int().positive(),
  pid: z.int().positive(),
  app: z.string(),
  w: z.number(),
  h: z.number(),
})
export type MacWindow = z.infer<typeof info>
const activation = z.object({ found: z.boolean(), activated: z.boolean() })

// Filter Cocoa dictionaries before crossing the JXA bridge.
const listScript = `
ObjC.import('AppKit')
ObjC.import('CoreGraphics')
function run(){
const all=ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly | $.kCGWindowListExcludeDesktopElements,0))
const rows=all.filteredArrayUsingPredicate($.NSPredicate.predicateWithFormat('kCGWindowLayer == 0'))
const result=[]
for(let i=0;i<rows.count;i++){
 const row=rows.objectAtIndex(i)
 const bounds=row.objectForKey('kCGWindowBounds')
 result.push({id:ObjC.unwrap(row.objectForKey('kCGWindowNumber')),pid:ObjC.unwrap(row.objectForKey('kCGWindowOwnerPID')),app:ObjC.unwrap(row.objectForKey('kCGWindowOwnerName'))||'',w:ObjC.unwrap(bounds.objectForKey('Width')),h:ObjC.unwrap(bounds.objectForKey('Height'))})
}
return JSON.stringify(result)
}`
const activateScript = `
ObjC.import('AppKit')
ObjC.import('CoreGraphics')
function run(argv){
 const all=ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionAll,0))
 const rows=all.filteredArrayUsingPredicate($.NSPredicate.predicateWithFormat('kCGWindowNumber == '+Number(argv[0])))
 if(!rows.count)return JSON.stringify({found:false,activated:false})
 const pid=ObjC.unwrap(rows.objectAtIndex(0).objectForKey('kCGWindowOwnerPID'))
 const self=Number($.NSProcessInfo.processInfo.environment.objectForKey('STUDIO_PID').js)
 const activated=pid!==self && !!$.NSRunningApplication.runningApplicationWithProcessIdentifier(pid).activateWithOptions(0)
 return JSON.stringify({found:true,activated})
}`

export async function macWindows(): Promise<MacWindow[]> {
  try {
    const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', listScript], {
      timeout: 2000,
      maxBuffer: 256 * 1024,
    })
    return z.array(info).parse(JSON.parse(stdout))
  } catch {
    return []
  }
}

export async function activateWindow(id: string) {
  if (!windowSourceId.safeParse(id).success) return null
  const n = Number(id.split(':')[1])
  if (!Number.isSafeInteger(n) || n <= 0 || n > 0xffffffff) return null
  try {
    const { stdout } = await run(
      '/usr/bin/osascript',
      ['-l', 'JavaScript', '-e', activateScript, String(n)],
      { timeout: 3000, maxBuffer: 1024, env: { STUDIO_PID: String(process.pid) } },
    )
    return activation.parse(JSON.parse(stdout))
  } catch {
    return null
  }
}
