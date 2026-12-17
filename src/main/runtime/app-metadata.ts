export function appDisplayName(isDev: boolean): string {
  return isDev ? 'CCLink Studio Dev' : 'CCLink Studio 开源版'
}

// Keep the existing data directory stable when the visible edition name changes.
export const APP_USER_DATA_DIR_NAME = 'CCLink Studio'
export const DEV_USER_DATA_DIR_NAME = 'CCLink Studio Dev'
