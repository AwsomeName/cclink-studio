export const NON_PROJECT_DIRECTORIES = new Set(['.git', '.hg', '.svn', 'node_modules'])
export const SEARCH_IGNORED_DIRECTORIES = new Set([
  ...NON_PROJECT_DIRECTORIES,
  'dist',
  'build',
  'out',
  'coverage',
])
