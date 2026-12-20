export function managedProfile(binary: string, dir: string, folder: string) {
  return [
    '(version 1)',
    '(deny default)',
    '(import "dyld-support.sb")',
    '(allow file-map-executable (subpath "/usr/lib") (subpath "/System/Library") (subpath ' +
      JSON.stringify(folder) +
      '))',
    '(allow file-read-metadata (path-ancestors ' +
      JSON.stringify(folder) +
      ') (path-ancestors ' +
      JSON.stringify(dir) +
      '))',
    '(allow sysctl-read)',
    '(allow network-bind network-inbound (local ip "localhost:*"))',
    '(allow process-exec (literal ' + JSON.stringify(binary) + '))',
    '(allow file-read* (subpath "/System/Library") (subpath "/usr/lib") (subpath "/usr/share/icu") (literal "/dev/urandom") (literal "/dev/null") (subpath ' +
      JSON.stringify(folder) +
      '))',
    '(allow file-read* file-write* (subpath ' + JSON.stringify(dir) + '))',
  ].join('\n')
}
