import { promises as nodeFs } from 'node:fs'

// Electron treats app.asar as a directory. Bundle operations must address the
// actual file, including when removing a partially copied or cancelled App.
const original = process.getBuiltinModule('original-fs') as typeof import('node:fs') | undefined
export const installationFs = original?.promises ?? nodeFs
