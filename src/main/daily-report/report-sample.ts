// Decode the already re-encoded JPEG. The host has no npm dependencies.
export async function reportSample(
  dir: string,
  file: string,
  run: (cwd: string, bin: string, ...args: string[]) => Promise<string>,
  read: (name: string) => Promise<Buffer>,
) {
  const out = dir + '/sample.bmp'
  if (process.platform === 'darwin') {
    await run(dir, 'sips', '-z', '48', '48', '-s', 'format', 'bmp', file, '--out', out)
  } else if (process.platform === 'win32') {
    await run(
      dir,
      'powershell.exe',
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      "Add-Type -AssemblyName System.Drawing; $i=[Drawing.Image]::FromFile((Resolve-Path 'image.jpg')); $b=New-Object Drawing.Bitmap $i,48,48; $b.Save((Join-Path $pwd sample.bmp),[Drawing.Imaging.ImageFormat]::Bmp); $b.Dispose();$i.Dispose()",
    )
  } else {
    const sample = (bin: string) => run(dir, bin, file, '-resize', '48x48!', 'BMP3:' + out)
    await sample('magick')
      .catch(() => sample('convert'))
      .catch(() =>
        run(
          dir,
          'python3',
          '-c',
          'from PIL import Image;import sys;Image.open(sys.argv[1]).convert("RGB").resize((48,48)).save(sys.argv[2])',
          file,
          out,
        ),
      )
  }
  const bmp = await read(out)
  const start = bmp.readUInt32LE(10),
    stride = bmp.readUInt16LE(28) / 8
  if (
    bmp.toString('ascii', 0, 2) !== 'BM' ||
    bmp.readInt32LE(18) !== 48 ||
    Math.abs(bmp.readInt32LE(22)) !== 48 ||
    ![3, 4].includes(stride) ||
    bmp.length < start + 2304 * stride
  )
    throw Error('图片采样失败')
  const rgb = Buffer.alloc(2304 * 3)
  for (let y = 0; y < 48; y++)
    for (let x = 0; x < 48; x++) {
      const row = bmp.readInt32LE(22) > 0 ? 47 - y : y
      for (let c = 0; c < 3; c++)
        rgb[(y * 48 + x) * 3 + c] = bmp[start + (row * 48 + x) * stride + 2 - c]
    }
  return rgb
}
