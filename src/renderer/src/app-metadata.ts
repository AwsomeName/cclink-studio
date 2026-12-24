import { version } from '../../../package.json'

export const APP_VERSION = version
export const APP_EDITION_NAME = `CCLink Studio${import.meta.env.DEV ? ' Dev' : ''}`
export const APP_EDITION_LABEL = `${APP_EDITION_NAME} v${APP_VERSION}`
