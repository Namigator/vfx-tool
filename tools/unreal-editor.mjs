// Starts the Unreal test project's editor on one Python script, off-screen.
// Interface: TEST_PROJECT, EDITOR_CMD, missing() -> message | undefined, runEditor(script, env, timeoutMs) -> spawn result.
// Env: VFX_UE_ROOT, VFX_UE_TEST_PROJECT, VFX_UE_EDITOR_ARGS (extra editor switches).
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

const UE_ROOT = process.env.VFX_UE_ROOT ?? 'F:/EpicGames/UE_5.8';
export const TEST_PROJECT = process.env.VFX_UE_TEST_PROJECT ?? 'F:/Dev2/UnrealVFXLab/UnrealVFXLab.uproject';
export const EDITOR_CMD = join(UE_ROOT, 'Engine/Binaries/Win64/UnrealEditor-Cmd.exe');
const EDITOR = join(UE_ROOT, 'Engine/Binaries/Win64/UnrealEditor.exe');

export function missing() {
  if (!existsSync(EDITOR_CMD) || !existsSync(TEST_PROJECT)) return `engine or test project not found (VFX_UE_ROOT=${UE_ROOT}, VFX_UE_TEST_PROJECT=${TEST_PROJECT}). Set those env vars if this machine differs.`;
}

// A pen-tablet driver whose Wintab32.dll fails to initialise (error 1114; on this PC the "Graphic Tablet" driver when its
// TabletService.exe is not running) crashes the editor right after startup inside StylusInputWintab. UE loads that module
// even with StylusInput disabled (Interchange / Modeling Tools depend on it; -DisablePlugins is ignored). 2026-10-19.
function tabletProblem() {
  if (process.platform !== 'win32') return;
  const probe = spawnSync('powershell', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(import.meta.dirname, 'wintab-probe.ps1')], { encoding: 'utf8', timeout: 60_000 });
  if (/FAILED, error 1114/.test(probe.stdout ?? '')) return 'Wintab32.dll (pen-tablet driver) fails to initialise (error 1114): the UE editor would crash at startup.\n' +
    '  Fix: start the tablet driver (C:/Program Files (x86)/MyTablet/TabletService.exe, needs admin; it starts at login),\n' +
    '  or plug the tablet in, or uninstall the tablet driver if it is not used. Re-check: powershell -File tools/wintab-probe.ps1';
}

/**
 * -game screenshots fire on the first, blank frame; -RenderOffscreen crashes in the StylusInput plugin;
 * -ExecutePythonScript closes the editor as soon as the script returns. Hence a windowed editor kept off-screen.
 * bThrottleCPUWhenNotForeground=False: an editor that starts without focus otherwise runs at 3 fps and the capture drew
 * NO particles at all, only lights + floor (2026-10-17; ~25 fps and particles with it off).
 */
export function runEditor(script, env, timeoutMs) {
  const problem = tabletProblem();
  if (problem) { console.error(problem); process.exit(2); }
  return spawnSync(EDITOR, [TEST_PROJECT, '-windowed', '-WinX=-4000', '-WinY=0', '-ResX=1280', '-ResY=720', '-nosplash', '-NoLiveCoding',
    '-ini:EditorPerProjectUserSettings:[/Script/UnrealEd.EditorPerformanceSettings]:bThrottleCPUWhenNotForeground=False',
    ...(process.env.VFX_UE_EDITOR_ARGS ?? '').split(/\s+/).filter(Boolean), `-ExecCmds=py ${resolve(script)}`, '-log'], {
    env: { ...process.env, MSYS_NO_PATHCONV: '1', ...env }, timeout: timeoutMs,
  });
}
