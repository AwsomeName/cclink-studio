import { version } from '../../../package.json'

export const APP_VERSION = version
export const APP_EDITION_LABEL = `CCLink Studio ${import.meta.env.DEV ? 'Dev' : '开源版'} v${APP_VERSION}`
