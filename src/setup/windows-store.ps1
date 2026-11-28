# The Windows credential store helper. The application runs this script as a child process
# for exactly three operations, one per invocation:
#
#   write     the person types the value at this window's own hidden prompt; the script
#             converts it in memory and writes a generic credential through the Windows
#             credential API. The value never appears on a command line, in an environment
#             variable, in a log, or in a configuration file.
#   presence  says whether the entry exists, by exit code, and prints nothing at all.
#   read      prints the value to standard output, for the provider adapter to capture in
#             memory at call time. Nothing else reads it.
#   remove    deletes the entry, so a person or a test can take a stored key back out.
#
# The target name is closed: the service name, a slash, and the provider account. Both the
# caller and this script refuse anything else, so a value can only ever land under a name
# this shape produced.
param(
  [Parameter(Mandatory = $true)]
  [ValidateSet('write', 'presence', 'read', 'remove')]
  [string]$Mode,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^bloom/[a-z][a-z0-9_-]{0,39}$')]
  [string]$TargetName,

  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[a-z][a-z0-9_-]{0,39}$')]
  [string]$Account
)

$ErrorActionPreference = 'Stop'

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;

public static class WindowsCredentialStore
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    public struct CREDENTIAL
    {
        public int Flags;
        public int Type;
        public string TargetName;
        public string Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public int CredentialBlobSize;
        public IntPtr CredentialBlob;
        public int Persist;
        public int AttributeCount;
        public IntPtr Attributes;
        public string TargetAlias;
        public string UserName;
    }

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredWriteW(ref CREDENTIAL credential, uint flags);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredReadW(string targetName, int type, uint flags, out IntPtr credential);

    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    public static extern bool CredDeleteW(string targetName, int type, uint flags);

    [DllImport("advapi32.dll")]
    public static extern void CredFree(IntPtr credential);
}
'@

$CRED_TYPE_GENERIC = 1
$CRED_PERSIST_LOCAL_MACHINE = 2

if ($Mode -eq 'write') {
    # The hidden prompt: the characters the person types are not echoed, and the plain
    # value exists only inside this process, only until the API call returns. When the
    # input is redirected (no console to prompt on, as on a build runner), one line is
    # read from the redirect instead; it never rides a command line or an environment
    # variable either way.
    if ([Console]::IsInputRedirected) {
        # No console to prompt on (a build runner, or a session whose input is a pipe):
        # one line is read from the redirect. It never rides a command line or an
        # environment variable, but it is not hidden the way the console prompt is, so
        # the person is told plainly before the line is read.
        [Console]::Error.WriteLine('The input is redirected, so the key is read from it and may be visible; run from a console for the hidden prompt.')
        $plain = [Console]::In.ReadLine()
        if ($null -eq $plain) { exit 1 }
    } else {
        $secure = Read-Host -Prompt "The key for $($TargetName) (typed hidden, stored by Windows)" -AsSecureString
        $plain = [Runtime.InteropServices.Marshal]::PtrToStringUni(
            [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure))
    }
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($plain)
        $blob = [Runtime.InteropServices.Marshal]::AllocHGlobal($bytes.Length)
        try {
            [Runtime.InteropServices.Marshal]::Copy($bytes, 0, $blob, $bytes.Length)
            $credential = New-Object WindowsCredentialStore+CREDENTIAL
            $credential.Type = $CRED_TYPE_GENERIC
            $credential.TargetName = $TargetName
            $credential.UserName = $Account
            $credential.CredentialBlobSize = $bytes.Length
            $credential.CredentialBlob = $blob
            $credential.Persist = $CRED_PERSIST_LOCAL_MACHINE
            if (-not [WindowsCredentialStore]::CredWriteW([ref]$credential, 0)) {
                exit 1
            }
        }
        finally {
            [Runtime.InteropServices.Marshal]::FreeHGlobal($blob)
            [Array]::Clear($bytes, 0, $bytes.Length)
        }
    }
    finally {
        $plain = $null
    }
    exit 0
}

if ($Mode -eq 'remove') {
    if (-not [WindowsCredentialStore]::CredDeleteW($TargetName, $CRED_TYPE_GENERIC, 0)) {
        exit 1
    }
    exit 0
}

$found = [IntPtr]::Zero
$read = [WindowsCredentialStore]::CredReadW($TargetName, $CRED_TYPE_GENERIC, 0, [ref]$found)
if (-not $read) {
    exit 1
}
try {
    $credential = [Runtime.InteropServices.Marshal]::PtrToStructure($found, [type][WindowsCredentialStore+CREDENTIAL])
    if ($Mode -eq 'presence') {
        # Existence only: the entry was found, and nothing of it is printed.
        exit 0
    }
    $stream = [Console]::OpenStandardOutput()
    $raw = New-Object byte[] $credential.CredentialBlobSize
    [Runtime.InteropServices.Marshal]::Copy($credential.CredentialBlob, $raw, 0, $raw.Length)
    $stream.Write($raw, 0, $raw.Length)
    $stream.WriteByte(10)
    [Array]::Clear($raw, 0, $raw.Length)
}
finally {
    [WindowsCredentialStore]::CredFree($found)
}
exit 0
