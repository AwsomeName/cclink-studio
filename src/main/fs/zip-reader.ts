import yauzl, { type Entry, type ZipFile } from 'yauzl'

export function openZipEntryStream(zipFile: ZipFile, entry: Entry): Promise<NodeJS.ReadableStream> {
  return new Promise((resolveStream, rejectStream) => {
    zipFile.openReadStream(entry, (error, stream) => {
      if (error || !stream) {
        rejectStream(error ?? new Error(`无法读取 ${entry.fileName}`))
        return
      }
      resolveStream(stream)
    })
  })
}

export function openZip(filePath: string | Buffer): Promise<ZipFile> {
  return new Promise((resolveZip, rejectZip) => {
    const onOpen = (error: Error | null, zipFile?: ZipFile): void => {
      if (error) {
        rejectZip(error)
        return
      }
      if (!zipFile) {
        rejectZip(new Error('无法打开 zip 压缩包'))
        return
      }
      resolveZip(zipFile)
    }
    if (typeof filePath === 'string') yauzl.open(filePath, { lazyEntries: true }, onOpen)
    else yauzl.fromBuffer(filePath, { lazyEntries: true }, onOpen)
  })
}
