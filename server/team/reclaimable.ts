// How much room deleting some folders would really make. `du` answers another question: APFS clones
// (`cp -c`, Finder's copies, many of a compiler's own) share their blocks, and `du` counts them in each.
//
// macOS tells for each file how much of it is private, which clone group it belongs to and how many
// files that group has (getattrlist(2): ATTR_CMNEXT_PRIVATESIZE, _CLONEID, _CLONE_REFCNT, _EXT_FLAGS).
// A group that lies wholly in what is deleted frees its blocks once; one with a member elsewhere frees
// none of them. Node cannot ask for these, but the Perl that comes with macOS can make the system call.
//
// One thing no call tells: whether a file elsewhere was cloned from one here and then changed in part.
// It holds on to the blocks it did not change and is not counted in the group. So wherever a group
// inside what is deleted decides the number, it is an estimate, and says so.
import { statfs } from "node:fs/promises";
import { inside } from "./temp-inspect";
import { run, type ExecResult } from "../core/exec";

export interface Reclaimable {
  /** Allocated, as `du` counts it: a hard-linked file once, clones each time. */
  bytes: number;
  /** What deleting everything together frees. Null when unknown. */
  reclaimableBytes: number | null;
  /** The number above is not exact, or there is none. */
  estimated: boolean;
}
export interface ReclaimableOptions { timeoutMs?: number; runCommand?: typeof run }
const TIMEOUT_MS = 120_000;

/** Linux file systems on which no two files share blocks: ext2 to ext4, and tmpfs. */
const UNSHARED = new Set([0xef53, 0x01021994]);

// Reads names and attributes only, never contents, never through a link and never into another disk.
// In: a mode, then the paths of each group; all end in NUL, and an empty one ends a group.
// Out, for each group: bytes, bytes freed, how many of those are uncertain, whether something could
// not be read.
//
// The numbers are those of <sys/attr.h>, <sys/syscall.h> and <sys/stat.h>. A record is its length, five
// words that say which attributes it has, and those attributes in the order of their bits.
const SCRIPT = String.raw`
use strict; use warnings; use Fcntl qw(:DEFAULT :mode);
binmode STDIN; my @in = split /\0/, do { local $/; <STDIN> // '' }, -1; pop @in;
my $mode = shift @in;
my $wanted = pack 'SSL5', 5, 0, 0x80000000|0x20000000|0x02000000|0x8|0x1, 0, 0, 0x4|0x1, 0x1000|0x200|0x100|0x8;
my $buf = "\0" x 262144;
my ($bytes, $freed, $unsure, $missed, %linked, %clones) = (0, 0, 0, 0);

# All names of one file have been seen: deleting them deletes it.
sub gone {
  my ($dev, $alloc, $private, $clone, $flags, $refs) = @_;
  if (!defined $private) { $freed += $alloc; $unsure += $alloc if $mode ne 'unshared'; return; }
  # EF_MAY_SHARE_BLOCKS is not set, or no full clone is left.
  if (!($flags & 1) || $refs < 2) { $freed += $private; $unsure += $alloc - $private if $flags & 1 && $alloc > $private; return; }
  my $group = $clones{"$dev:$clone"} ||= { seen => 0, refs => $refs, alloc => $alloc, private => 0 };
  $group->{seen}++; $group->{private} += $private;
}
sub file {
  my ($dev, $id, $links, @file) = @_;
  if ($links < 2) { $bytes += $file[0]; return gone($dev, @file); }
  my $known = $linked{"$dev:$id"} ||= { seen => 0, links => $links, file => [$dev, @file] };
  $bytes += $file[0] if !$known->{seen}++;
}
sub record {
  my ($at) = @_;
  my ($size, $common, undef, undef, $forfile, $extended) = unpack 'L6', substr $buf, $at, 24;
  my $p = $at + 24;
  my $take = sub { my ($has, $kind, $length, $none) = @_; return $none if !$has; my $v = unpack $kind, substr $buf, $p, $length; $p += $length; $v };
  my $error = $take->($common & 0x20000000, 'L', 4, 0);
  my ($offset, $length) = unpack 'lL', substr $buf, $p, 8;
  my $name = substr $buf, $p + $offset, $length - 1; $p += 8;
  my $type = $take->($common & 0x8, 'L', 4, 0);
  my $id = $take->($common & 0x02000000, 'Q', 8, 0);
  my $links = $take->($forfile & 0x1, 'L', 4, 1);
  my $alloc = $take->($forfile & 0x4, 'Q', 8, 0);
  my $private = $take->($extended & 0x8, 'q', 8, undef);
  my $clone = $take->($extended & 0x100, 'Q', 8, 0);
  my $flags = $take->($extended & 0x200, 'Q', 8, 0);
  my $refs = $take->($extended & 0x1000, 'L', 4, 0);
  # A private size without the rest does not say who shares what is not private.
  $private = undef if ($extended & 0x1308) != 0x1308;
  return ($size, $error, $name, $type, $id, $links, $alloc, $private, $clone, $flags, $refs);
}
sub walk {
  my ($dev, @todo) = @_;
  while (@todo) {
    my $dir = pop @todo;
    # What a build removes meanwhile (ENOENT, ENOTDIR) is no gap. What cannot be read is one.
    if (!sysopen my $handle, $dir, O_RDONLY|O_NOFOLLOW|O_NONBLOCK|O_DIRECTORY) { $missed = 1 if $! != 2 && $! != 20; }
    elsif ((stat $handle)[0] != $dev) { next; }
    elsif ($mode eq 'bulk') {
      my $count;
      while (($count = syscall 461, fileno $handle, $wanted, $buf, length $buf, 0x20) > 0) {
        my $at = 0;
        for (1 .. $count) {
          my ($size, $error, $name, $type, @file) = record($at); $at += $size;
          if ($error) { $missed = 1; } elsif ($type == 2) { push @todo, "$dir/$name"; } else { file($dev, @file); }
        }
      }
      die "getattrlistbulk: $!\n" if $count < 0;
    }
    elsif (opendir my $list, $dir) {
      for my $name (readdir $list) {
        next if $name eq '.' || $name eq '..';
        my @s = lstat "$dir/$name"; next if !@s || $s[0] != $dev;
        if (S_ISDIR($s[2])) { add($s[12]); push @todo, "$dir/$name"; } else { file($dev, $s[1], $s[3], $s[12] * 512); }
      }
    }
    else { $missed = 1; }
  }
}
# A folder itself is shared with nothing.
sub add { $bytes += $_[0] * 512; $freed += $_[0] * 512; }

for my $path (@in) {
  if ($path ne '') {
    my @s = lstat $path;
    if (!@s) { $missed = 1; }
    elsif (S_ISDIR($s[2])) { add($s[12]); walk($s[0], $path); }
    elsif ($mode ne 'bulk') { file($s[0], $s[1], $s[3], $s[12] * 512); }
    elsif (syscall(220, "$path", $wanted, $buf, length $buf, 0x21) < 0) { die "getattrlist: $!\n"; }
    else { my (undef, $error, undef, undef, @file) = record(0); if ($error) { $missed = 1; } else { file($s[0], @file); } }
    next;
  }
  # A file with a name elsewhere stays, and its clone group with it.
  for (values %linked) { gone(@{$_->{file}}) if $_->{seen} >= $_->{links}; }
  for (values %clones) {
    if ($_->{seen} >= $_->{refs}) { $freed += $_->{alloc}; $unsure += $_->{alloc}; } else { $freed += $_->{private}; }
  }
  print "$bytes $freed $unsure $missed\n";
  ($bytes, $freed, $unsure, $missed) = (0, 0, 0, 0); %linked = %clones = ();
}
`;

/** One measurement at a time in this process: it reads the disk that builds are using. */
let chain: Promise<unknown> = Promise.resolve();

/** Measures each group by itself: the answer for one supposes that only its paths are deleted. Null
 * for a group of which not even the size is known. */
export function measureGroups(groups: readonly (readonly string[])[], options: ReclaimableOptions = {}): Promise<(Reclaimable | null)[]> {
  const next = chain.then(() => measure(groups.map(outermost), options));
  chain = next.catch(() => {});
  return next;
}
/** What deleting all of `paths` together frees. Never throws; bytes is 0 when nothing could be read. */
export async function measureReclaimable(paths: readonly string[], options: ReclaimableOptions = {}): Promise<Reclaimable> {
  if (!paths.length) return { bytes: 0, reclaimableBytes: 0, estimated: false };
  const [found] = await measureGroups([paths], options).catch(() => [null]);
  return found ?? { bytes: 0, reclaimableBytes: null, estimated: true };
}

/** Without paths that lie in another one, which would count twice. */
const outermost = (paths: readonly string[]) => [...new Set(paths)].filter((path, _, all) => !all.some(other => other !== path && inside(path, other)));

async function mode(path: string): Promise<string> {
  if (process.platform === "darwin") return "bulk";
  return UNSHARED.has(await statfs(path).then(stat => stat.type, () => 0)) ? "unshared" : "plain";
}
async function measure(groups: string[][], { timeoutMs = TIMEOUT_MS, runCommand = run }: ReclaimableOptions): Promise<(Reclaimable | null)[]> {
  if (!groups.length) return [];
  const until = Date.now() + timeoutMs;
  // Low priority, like every measurement here.
  const nice = (args: string[], stdin?: string): Promise<ExecResult> => runCommand("nice", ["-n", "10", ...args], { timeoutMs: Math.max(1, until - Date.now()), stdin, env: { LC_ALL: "C" } });
  const modes = await Promise.all(groups.map(group => mode(group[0] ?? "/")));
  const result = await nice([process.platform === "darwin" ? "/usr/bin/perl" : "perl", "-e", SCRIPT],
    [modes.every(item => item === modes[0]) ? modes[0] : "plain", ...groups.flatMap(group => [...group, ""])].join("\0") + "\0");
  const lines = result.stdout.split("\n").filter(Boolean).map(line => /^(\d+) (\d+) (\d+) ([01])$/.exec(line));
  if (result.code === 0 && !result.spawnError && !result.timedOut && !result.truncated && lines.length === groups.length && lines.every(line => line))
    return lines.map(line => ({ bytes: Number(line![1]), reclaimableBytes: Number(line![2]), estimated: line![3] !== "0" || line![4] !== "0" }));
  if (result.timedOut) return groups.map(() => null);
  // No Perl, or a system that does not know the call: the size is all there is to tell. A file that a
  // running build removes meanwhile makes `du` complain and exit with 1, but its totals still stand.
  const sizes: (Reclaimable | null)[] = [];
  for (const group of groups) {
    const du = await nice(["du", "-skx", ...group]);
    const found = du.spawnError || du.timedOut || du.truncated ? [] : du.stdout.split("\n").flatMap(line => /^(\d+)\t\//.exec(line)?.[1] ?? []);
    sizes.push(found.length ? { bytes: found.reduce((sum, size) => sum + Number(size) * 1024, 0), reclaimableBytes: null, estimated: true } : null);
  }
  return sizes;
}
