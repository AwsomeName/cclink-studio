/** The id in a folder's video-project.json, or null when it is not a video project. */
export async function readVideoProjectId(directory: string): Promise<string | null> {
  try {
    const file = await window.cclinkStudio.fs.readFile(
      `${directory.replace(/\/+$/, '')}/video-project.json`,
    )
    const value = JSON.parse(file.content) as { id?: unknown }
    return typeof value.id === 'string' ? value.id : null
  } catch {
    return null
  }
}
