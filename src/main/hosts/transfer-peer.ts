// A fixed, foreground process per endpoint. Only framed stdin contains paths.
// Uses Perl core modules on macOS and Linux. No installation or remote script file.
export const peerProgram = String.raw`
use strict;
use warnings;
use Fcntl qw(:DEFAULT :mode :flock O_NOFOLLOW);
use JSON::PP;
use Cwd qw(realpath);
use Encode qw(encode_utf8 decode_utf8 FB_CROAK);
use Digest::SHA;
use Time::HiRes qw(lstat stat utime);
use IO::Handle;
use Sys::Hostname;
# Stop silent prefix/verification passes when the foreground SSH channel closes.
sub detached {
  my $in="";
  vec($in,fileno(STDIN),1)=1;
  return select($in,undef,undef,0)>0;
}
binmode STDIN;
binmode STDOUT;
$|=1;
umask 077;
my $machine=hostname();
my $verified;
my $home=realpath($ENV{HOME});
sub send_reply { print encode_json($_[0]),"\n" or exit 1 }
sub fail {
  my $code=shift || ($!{ENOSPC} || $!{EDQUOT} ? "full" : $!{EEXIST} ? "exists" :
    $!{EPERM} && $^O eq "darwin" ? "privacy" : $!{EACCES} || $!{EPERM} || $!{EROFS} ? "denied" :
    $!{ENOENT} ? "missing" : "io");
  send_reply({error=>$code});
  exit 1;
}
sub key { return join(":",$machine,@_[0,1]) }
sub text {
  my $s=shift;
  my $value=eval { decode_utf8($s,FB_CROAK) };
  fail("encoding") if $@;
  return $value;
}
sub info {
  my ($p,$name)=@_;
  my @s=lstat($p);
  if(!@s){return undef if $!{ENOENT};fail()}
  return {name=>text($name),key=>key(@s),kind=>S_ISDIR($s[2])?"dir":S_ISREG($s[2])?"file":"other",
    mode=>($s[2]&0777),size=>0+$s[7],mtime=>sprintf("%.9f",$s[9]),ctime=>sprintf("%.9f",$s[10])};
}
sub space {
  my $p=shift;
  local $ENV{LC_ALL}="C";
  open(my $df,"-|","/bin/df","-Pk",$p) or fail("space");
  my $out=do{local $/;<$df>};
  close($df) or fail("space");
  $out =~ /\s+\d+\s+\d+\s+(\d+)\s+\d+%\s/ or fail("space");
  return 1024*$1;
}
sub own {
  my ($p,$id)=@_;
  my @s=lstat($p);
  return undef if !@s && $!{ENOENT};
  fail("foreign") unless @s && S_ISREG($s[2]) && key(@s) eq $id;
  return \@s;
}
sub regular {
  my ($p,$id,$flags)=@_;
  sysopen(my $fh,$p,$flags|O_NOFOLLOW|O_NONBLOCK) or fail();
  my @s=stat($fh);
  fail("foreign") unless @s && S_ISREG($s[2]) && key(@s) eq $id;
  if ($flags & O_WRONLY) {
    fail("foreign") unless $s[3]==1;
    flock($fh,LOCK_EX|LOCK_NB) or fail("busy");
  }
  return $fh;
}
sub check_parent {
  my ($p)=@_;
  $p =~ s{/[^/]+$}{};
  while(length $p){
    my @s=lstat($p);
    fail() unless @s;
    fail("link") unless S_ISDIR($s[2]);
    $p =~ s{/[^/]+$}{};
  }
}
# Only change metadata through a validated descriptor. An unsupported mode or
# timestamp on a removable volume must not turn a verified copy into a failure.
sub metadata {
  my ($fh,$q)=@_;
  utime((stat($fh))[8],0+$q->{mtime},$fh) if defined $q->{mtime};
  chmod($q->{mode}&0777,$fh) if defined $q->{mode};
}
sub same_file {
  my ($p,$fh)=@_;
  my @a=lstat($p);
  my @b=stat($fh);
  return @a && @b && S_ISREG($a[2]) && key(@a) eq key(@b);
}
sub drop_owned {
  my ($p,$fh)=@_;
  return same_file($p,$fh) && unlink($p);
}
# Check both operations on the actual volume before sending payload. The two
# random probe names are never user destinations, even if there is a collision.
my %strategies;
sub strategy {
  my ($dir,$nonce)=@_;
  my @s=lstat($dir);
  fail() unless @s;
  fail("link") unless S_ISDIR($s[2]);
  return $strategies{$s[0]} if $strategies{$s[0]};
  my $a="$dir/.cclink-xfer-$nonce.probe";
  my $b="$a.next";
  sysopen(my $fh,$a,O_CREAT|O_EXCL|O_RDWR|O_NOFOLLOW,0600) or fail();
  my $mode="reserve";
  if(link($a,$b)){
    unless(drop_owned($b,$fh)){
      drop_owned($a,$fh);
      fail("unsupported");
    }
    $mode="link";
  }
  if(sysopen(my $second,$b,O_CREAT|O_EXCL|O_RDWR|O_NOFOLLOW,0600)){
    # Exercise both streaming and atomic replacement on our own probes.
    # exFAT allocates a different inode at the first write.
    if(syswrite($fh,"a") && syswrite($second,"b") &&
       flock($second,LOCK_EX|LOCK_NB) && $second->sync &&
       same_file($a,$fh) && same_file($b,$second) && rename($b,$a)){
      drop_owned($a,$second) or fail("unsupported");
      return $strategies{$s[0]}=$mode;
    }
    drop_owned($b,$second);
  }
  drop_owned($a,$fh);
  fail("unsupported");
}
sub marked {
  my ($p,$fh,$token)=@_;
  my @s=stat($fh);
  return 0 unless @s && $s[3]==1 && $s[7]==length($token);
  sysseek($fh,0,0) or fail();
  my $r=sysread($fh,my $buf,length($token));
  fail() unless defined $r;
  return $buf eq $token && same_file($p,$fh);
}
# Darwin can rename or remove ._name together with name on exFAT. Never
# sacrifice a standalone neighbor to an implicit filesystem side effect.
sub check_sidecar {
  my ($p,$replacing)=@_;
  return unless $^O eq "darwin";
  $p =~ s{/([^/]+)$}{/._$1};
  my @s=lstat($p);
  return if !@s && ($!{ENOENT} || $!{ENAMETOOLONG});
  fail("sidecar") unless $replacing && @s && S_ISREG($s[2]);
  sysopen(my $fh,$p,O_RDONLY|O_NOFOLLOW|O_NONBLOCK) or fail("sidecar");
  # AppleDouble header, version 2. Unknown data is not metadata.
  my $buf;
  fail("sidecar") unless sysread($fh,$buf,8)==8 && $buf eq pack("NN",0x51607,0x20000);
}
sub handle {
  my ($q)=@_;
  my ($op,$id,$n,$off)=@$q{qw(op id size offset)};
  my $p=defined $q->{path}?encode_utf8($q->{path}):$home;
  if($op eq "list" || $op eq "space"){
    my $real=realpath($p) or fail();
    if($op eq "space"){
      my @keys;
      while(1){
        my @s=stat($real); @s or fail();
        push @keys,key(@s);
        last if $real eq "/";
        $real =~ s{/[^/]+$}{}; $real ||= "/";
      }
      return {free=>space($p),ancestors=>\@keys};
    }
    $p=$real;
  }
  check_parent($p) unless $p eq "/";
  if(defined $q->{parent}){
    my $parent=$p;
    $parent =~ s{/[^/]+$}{};
    my @s=lstat($parent || "/");
    fail("parent") unless @s && S_ISDIR($s[2]) && key(@s) eq $q->{parent};
  }
  if($op eq "list" || $op eq "children"){
    my @s=lstat($p); @s or fail();
    fail("link") unless S_ISDIR($s[2]);
    opendir(my $d,$p) or fail();
    my @files;
    while(defined(my $name=readdir($d))){
      next if $name eq "." || $name eq "..";
      my $f=info("$p/$name",$name);
      push @files,$f if $f;
      fail("limit") if @files>20000;
    }
    closedir($d);
    return \@files if $op eq "children";
    return {entries=>\@files,path=>text($p),home=>text($home),free=>space($p)};
  }
  if($op eq "stat"){return info($p,($p =~ m{([^/]+)$})[0])}
  if($op eq "mkdir"){mkdir($p) or fail();return 1}
  if($op eq "strategy"){return strategy($p,$q->{nonce})}
  if($op eq "directory"){
    sysopen(my $fh,$p,O_RDONLY|O_NOFOLLOW|O_NONBLOCK) or fail();
    my @s=stat($fh);
    fail("foreign") unless @s && S_ISDIR($s[2]) && key(@s) eq $id;
    metadata($fh,$q);
    return 1;
  }
  if($op eq "first"){
    my $fh=regular($p,$id,O_RDONLY);
    sysread($fh,my $buf,1)==1 or fail("changed");
    return ord($buf);
  }
  if($op eq "create"){
    sysopen(my $fh,$p,O_CREAT|O_EXCL|O_WRONLY|O_NOFOLLOW,0600) or fail();
    if(defined $q->{first} && !syswrite($fh,chr($q->{first}))){
      my $err=0+$!;
      drop_owned($p,$fh);
      $!=$err;
      fail();
    }
    my @s=stat($fh); @s or fail();
    return key(@s);
  }
  if($op eq "discard"){
    unlink($p) or fail() if own($p,$id);
    return 1;
  }
  if($op eq "unreserve"){
    my @s=lstat($p);
    if(!@s){return 1 if $!{ENOENT};fail()}
    return 1 unless S_ISREG($s[2]) && $s[7]==length($q->{token});
    sysopen(my $fh,$p,O_RDONLY|O_NONBLOCK|O_NOFOLLOW) or fail();
    if(marked($p,$fh,$q->{token})){drop_owned($p,$fh) or fail()}
    return 1;
  }
  if($op eq "commit"){
    my $to=encode_utf8($q->{to});
    my $s=own($p,$id);
    fail("foreign") unless $s && $s->[7]==$n && $s->[3]==1;
    fail("mismatch") unless defined($verified) && $verified eq join(":",$id,@$s[7,9,10]);
    undef $verified;
    my $file=regular($p,$id,O_RDONLY);
    if(defined $q->{replace}){
      check_sidecar($to,1) if ($strategies{$s->[0]} || "") eq "reserve";
      my $old=info($to,"target");
      return 0 unless $old && $old->{kind} eq "file" && join(":",@$old{qw(key size mtime ctime)}) eq $q->{replace};
      rename($p,$to) or fail();
    } elsif(defined $q->{token}){
      # Without atomic no-replace rename, reserve just before publication.
      # Never treat another writer's empty file as our own.
      return 0 if lstat($to);
      check_sidecar($to,0);
      my $token=$q->{token};
      unless(sysopen(my $claim,$to,O_CREAT|O_EXCL|O_RDWR|O_NOFOLLOW,0600)){
        return 0 if $!{EEXIST};
        fail();
      } else {
        unless(syswrite($claim,$token)==length($token) && $claim->sync){
          my $err=0+$!;
          drop_owned($to,$claim);
          $!=$err;
          fail();
        }
        return 0 unless marked($to,$claim,$token);
        unless(rename($p,$to)){
          my $err=0+$!;
          drop_owned($to,$claim) if marked($to,$claim,$token);
          $!=$err;
          fail();
        }
      }
    } else {
      unless(link($p,$to)){return 0 if $!{EEXIST}; fail()}
      unlink($p) or fail();
    }
    metadata($file,$q);
    return 1;
  }
  if($op eq "write"){
    my $fh=regular($p,$id,O_WRONLY|O_APPEND);
    fail("foreign") unless (stat($fh))[7]==$off;
    send_reply(1);
    my $remaining=$n-$off;
    while($remaining>0){
      my $r=read(STDIN,my $buf,$remaining>262144?262144:$remaining);
      exit 1 unless $r;
      my $i=0;
      while($i<$r){
        my $w=syswrite($fh,$buf,$r-$i,$i); $w or fail();
        $i+=$w;
      }
      $remaining-=$r;
    }
    $fh->sync or fail();
    close($fh) or fail();
    send_reply(1);
    $op="hash";
  }
  if($op eq "read" || $op eq "hash"){
    my $fh=regular($p,$id,O_RDONLY);
    my $sha=Digest::SHA->new(256);
    fail("changed") unless (stat($fh))[7]==$n;
    send_reply(1) if $op eq "read";
    my $pos=0;
    my $before=join(":",$id,(stat($fh))[7,9,10]);
    while($pos<$n){
      exit 1 if detached();
      my $r=sysread($fh,my $buf,$n-$pos>262144?262144:$n-$pos);
      if(!$r){exit 1 if $op eq "read";fail("mismatch")}
      $sha->add($buf);
      if($op eq "read" && $pos+$r>$off){
        print substr($buf,$pos<$off?$off-$pos:0) or exit 1;
      }
      $pos+=$r;
    }
    if($op eq "hash"){
      $verified=join(":",$id,(stat($fh))[7,9,10]);
      fail("mismatch") unless $before eq $verified;
    }
    return $sha->hexdigest;
  }
  fail("io");
}
print "\nCCLINK-XFER-1\n" or exit 1;
while(my $line=<STDIN>){ send_reply(handle(decode_json($line))) }
`
