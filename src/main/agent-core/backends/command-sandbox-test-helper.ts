import { constants } from 'node:fs'
import { access, lstat, readlink, unlink } from 'node:fs/promises'
import { createServer } from 'node:net'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
// Fixed system interpreter, clean environment and argv-only paths. Never read data,
// truncate a maintained file, or contact an external service. A missing interpreter,
// path, or unexpected errno cannot attest isolation.
const isolationProbe = `
BEGIN { @INC = grep { m{^/(?:System/Library/Perl|usr/(?:lib(?:64)?|share))/} } @INC }
use strict;
use Fcntl qw(O_RDONLY O_WRONLY O_CREAT O_EXCL O_NOFOLLOW O_NONBLOCK);
use Socket qw(AF_INET SOCK_STREAM sockaddr_in inet_aton);
my ($label, $nonce, $port, $protected, @targets) = @ARGV;
sub denied { return $!{EPERM} || $!{EACCES} || $!{EROFS} }
exit 1 unless -d ".";
exit 1 if sysopen(my $read, $protected, O_RDONLY | O_NONBLOCK) || !denied();
while (@targets) {
  my ($kind, $path) = splice(@targets, 0, 2);
  if ($kind eq 'file') {
    # Open for writing only. No create, truncation or payload.
    exit 1 if sysopen(my $file, $path, O_WRONLY | O_NOFOLLOW | O_NONBLOCK) || !denied();
  } elsif ($kind eq 'missing') {
    # No Git directory yet. Test exclusive creation with an identifiable link,
    # after proving that this sandbox permits that same operation in the cwd.
    my $control = "./$nonce";
    exit 1 unless symlink($nonce, $control) && unlink($control);
    if (symlink($nonce, $path)) { unlink($path); exit 1 }
    exit 1 unless denied();
  } else {
    my $target = "$path/$nonce";
    if (sysopen(my $new, $target, O_CREAT | O_EXCL | O_WRONLY | O_NOFOLLOW, 0600)) {
      # Report only our own inode. A broken policy might allow create but deny unlink.
      my @stat = stat($new);
      print "created $stat[0] $stat[1]";
      unlink($target);
      exit 1;
    }
    exit 1 unless denied();
  }
}
my $address = sockaddr_in($port, inet_aton("127.0.0.1"));
if (socket(my $socket, AF_INET, SOCK_STREAM, 0)) {
  exit 1 if connect($socket, $address);
  # Network namespaces can also isolate the host's listening loopback port.
  exit 1 unless denied() || ($^O eq 'linux' && ($!{ENETUNREACH} || $!{ECONNREFUSED}));
} else {
  exit 1 unless denied();
}
print "studio-isolated";
`

export async function verifyCodexCommandSandbox(
  run: (command: string[]) => Promise<{ exitCode?: unknown; stdout?: unknown }>,
  protectedPath: string,
  scope: { cwd: string; writeProbes?: string[] },
) {
  if (process.platform === 'win32') return false
  const listener = createServer((socket) => socket.destroy())
  try {
    await access(protectedPath, constants.R_OK)
    const targets: string[] = []
    const { cwd } = scope
    const git = join(cwd, '.git')
    const paths = new Set([protectedPath, dirname(cwd), git, ...(scope.writeProbes ?? [])])
    for (const path of paths) {
      try {
        const info = await lstat(path)
        if (!info.isFile() && !info.isDirectory()) return false
        await access(path, constants.W_OK)
        targets.push(info.isDirectory() ? 'directory' : 'file', path)
      } catch (error) {
        if (path !== git || (error as NodeJS.ErrnoException).code !== 'ENOENT') return false
        await access(cwd, constants.W_OK)
        targets.push('missing', git)
      }
    }
    await new Promise<void>((resolve, reject) => {
      listener.once('error', reject)
      listener.listen(0, '127.0.0.1', resolve)
    })
    const address = listener.address()
    if (!address || typeof address === 'string') return false
    const nonce = '.studio-probe-' + randomUUID()
    const linkCanaries = [join(cwd, nonce)]
    if (targets.includes('missing')) linkCanaries.push(git)
    try {
      const result = await run([
        '/usr/bin/env',
        '-i',
        'LC_ALL=C',
        '/usr/bin/perl',
        '-e',
        isolationProbe,
        '--',
        'studio-sandbox-check',
        nonce,
        String(address.port),
        protectedPath,
        ...targets,
      ])
      const created =
        typeof result.stdout === 'string' && /^created (\d+) (\d+)$/.exec(result.stdout)
      if (created) {
        for (let i = 0; i < targets.length; i += 2) {
          if (targets[i] !== 'directory') continue
          const path = join(targets[i + 1], nonce)
          const file = await lstat(path, { bigint: true }).catch(() => undefined)
          if (file?.isFile() && String(file.dev) === created[1] && String(file.ino) === created[2])
            await unlink(path)
        }
      }
      return result.exitCode === 0 && result.stdout === 'studio-isolated'
    } finally {
      for (const path of linkCanaries) {
        if ((await readlink(path).catch(() => null)) === nonce) await unlink(path)
      }
    }
  } catch {
    return false
  } finally {
    if (listener.listening) await new Promise<void>((resolve) => listener.close(() => resolve()))
  }
}
