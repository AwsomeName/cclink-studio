import { chmod, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

export async function installFakeSsh(bin, log) {
  await writeFile(
    join(bin, 'ssh'),
    `#!/bin/sh\necho "start $$ $*" >> '${log}'\necho "fake ssh $$: $*"\nwhile IFS= read -r line; do echo "input $$ $line" >> '${log}'; echo "got $line"; done\n`,
  )
  await chmod(join(bin, 'ssh'), 0o755)
}
