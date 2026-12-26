# Roblox film, stage 2: plays a place in Studio and saves its window as JPEGs named by capture time (UTC ms), also while
# other windows cover it. A small plugin (StartPlay.lua, there only while Studio opens) presses Play; the keyboard is
# the fallback, for which it takes the focus for a moment.
#   powershell -File tools/roblox-film/film.ps1 -Place <x.rbxl> -Out <dir> [-Seconds 90]
# -LogOnly takes no pictures. Stops at the place's "[FILM] DONE" line. Prints its [FILM] lines and script errors.
# Shares studio-drive.lock with the other Studio tools on this PC and only ever closes the Studio it started.
param([Parameter(Mandatory)][string]$Place, [Parameter(Mandatory)][string]$Out, [int]$Seconds = 90, [switch]$LogOnly)
$ErrorActionPreference = 'Stop'
$Place = (Resolve-Path $Place).Path
$name = Split-Path -Leaf $Place
$Out = (New-Item -ItemType Directory -Force $Out).FullName
Get-ChildItem $Out -Filter '*.jpg' | Remove-Item
Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Drawing; using System.Drawing.Imaging; using System.Runtime.InteropServices; using System.Threading;
public static class Film {
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] static extern bool EnumWindows(P p, IntPtr l);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  delegate bool P(IntPtr h, IntPtr l);
  struct R { public int L, T, Rt, B; }
  public static volatile bool Stop; public static int Count;
  static IntPtr Largest(uint pid) {
    IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p); R r;
      if (p == pid && IsWindowVisible(h) && GetWindowRect(h, out r)) { long a = (long)(r.Rt - r.L) * (r.B - r.T); if (a > area) { area = a; best = h; } } return true; }, IntPtr.Zero);
    return best;
  }
  public static void Start(uint pid, string dir) {
    SetProcessDPIAware(); IntPtr h = Largest(pid); Stop = false; Count = 0;
    ImageCodecInfo jpeg = Array.Find(ImageCodecInfo.GetImageEncoders(), c => c.MimeType == "image/jpeg");
    for (int n = 0; n < 3; n++) new Thread(() => {
      var q = new EncoderParameters(1); q.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 93L);
      while (!Stop) {
        R r; GetWindowRect(h, out r); int w = r.Rt - r.L, t = r.B - r.T; if (w < 50 || t < 50) { Thread.Sleep(50); continue; }
        using (var b = new Bitmap(w, t, PixelFormat.Format24bppRgb)) {
          long ms = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds;
          using (var g = Graphics.FromImage(b)) { IntPtr dc = g.GetHdc(); PrintWindow(h, dc, 2); g.ReleaseHdc(dc); }
          try { b.Save(dir + "\\" + ms + ".jpg", jpeg, q); Interlocked.Increment(ref Count); } catch (Exception) { }
        }
      }
    }) { IsBackground = true }.Start();
  }
}
'@
$lock = $null
$deadline = (Get-Date).AddMinutes(25)
while (-not $lock) {
  try { $lock = [IO.File]::Open("$env:LOCALAPPDATA\Temp\studio-drive.lock", 'OpenOrCreate', 'ReadWrite', 'Read') }
  catch { if ((Get-Date) -gt $deadline) { throw 'another Studio tool holds studio-drive.lock' }; Start-Sleep 2 }
}
function Read-Log($path) {
  $stream = [IO.File]::Open($path, 'Open', 'Read', 'ReadWrite') # Studio keeps the file open for writing
  try { (New-Object IO.StreamReader($stream)).ReadToEnd() } finally { $stream.Dispose() }
}
$own = $null; $log = $null
$plugin = "$env:LOCALAPPDATA\Roblox\Plugins\VfxFilmStart.lua"
$before = [Film]::GetForegroundWindow()
try {
  $began = Get-Date
  Copy-Item (Join-Path $PSScriptRoot 'StartPlay.lua') $plugin
  $exe = Get-ChildItem "$env:LOCALAPPDATA\Roblox\Versions\*\RobloxStudioBeta.exe" | Sort-Object LastWriteTime -Descending | Select-Object -First 1
  Start-Process -FilePath $exe.FullName -ArgumentList "`"$Place`""
  for ($i = 0; $i -lt 60 -and -not $log; $i++) {
    Start-Sleep 1
    $own = Get-CimInstance Win32_Process -Filter "Name='RobloxStudioBeta.exe'" | Where-Object { $_.CommandLine -like "*$Place*" } | Select-Object -First 1 -ExpandProperty ProcessId
    $log = Get-ChildItem "$env:LOCALAPPDATA\Roblox\logs\*Studio*.log" | Where-Object { $_.LastWriteTime -gt $began -and (Read-Log $_.FullName) -like "*$name*" } | Select-Object -First 1
  }
  if (-not $own -or -not $log) { throw 'Studio did not start' }
  $playing = $false
  for ($i = 0; $i -lt 50 -and -not $playing; $i++) { Start-Sleep 1; $playing = (Read-Log $log.FullName) -match '\[FILM\]' }
  Remove-Item $plugin -ErrorAction SilentlyContinue
  for ($try = 1; $try -le 4 -and -not $playing; $try++) {
    Start-Sleep 9
    $said = & powershell -NoProfile -ExecutionPolicy Bypass -File "$env:USERPROFILE\.claude\tools\drive.ps1" key $name '{F5}' 2>&1
    "F5 attempt ${try}: $said"
    for ($i = 0; $i -lt 14 -and -not $playing; $i++) { Start-Sleep -Milliseconds 700; $playing = (Read-Log $log.FullName) -match '\[FILM\]' }
  }
  if (-not $playing) { throw 'Play never started' }
  [void][Film]::SetForegroundWindow($before)
  if (-not $LogOnly) { [Film]::Start([uint32]$own, $Out) }
  $end = (Get-Date).AddSeconds($Seconds)
  while ((Get-Date) -lt $end -and -not ((Read-Log $log.FullName) -match '\[FILM\] DONE')) { Start-Sleep 1 }
  [Film]::Stop = $true
  Start-Sleep 1
  "$([Film]::Count) pictures in $Out"
} finally {
  Remove-Item $plugin -ErrorAction SilentlyContinue
  if ($log) { (Read-Log $log.FullName) -split "`n" | Where-Object { $_ -match '\[FILM\] (ERROR|DONE)|EffectPlayer|Stage:|Lab:|Failed to load|is not a valid member|attempt to' } | Select-Object -First 200 | ForEach-Object { $_.Trim().Substring(0, [Math]::Min(260, $_.Trim().Length)) } }
  if ($own) {
    $p = Get-CimInstance Win32_Process -Filter "ProcessId=$own"
    if ($p -and $p.CommandLine -like "*$Place*") { Stop-Process -Id $own -Force }
  }
  $lock.Dispose()
}
