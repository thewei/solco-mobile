// [INPUT]: the bundle id of the app in front on the Mac (the shown window's, or `session.state.frontApp` for the whole desktop).
// [OUTPUT]: `appShortcuts(bundleId)` — the shortcuts that app's bar offers — and `APP_PRESETS`.
// [POS]: The phone's per-app shortcut table (2026-11-15). Pure data: a bar of ⌘-chords the phone cannot type in one tap, fixed per app
//        family; every chord goes through `KeyComposer.shortcut`. An app not in the table gets the common set (Spotlight, Mission
//        Control, App Exposé, Undo, Redo). Only the bundle id is ever sent from the Mac, never a name or a title.
// [PROTOCOL]: 变更时更新此头部
import { APP_EXPOSE, MISSION_CONTROL, type Shortcut } from './keys';

const cmd = (label: string, code: string): Shortcut => ({ label, mods: ['Meta'], code });
const shiftCmd = (label: string, code: string): Shortcut => ({ label, mods: ['Meta', 'Shift'], code });
const ctrl = (label: string, code: string): Shortcut => ({ label, mods: ['Control'], code });
const plain = (label: string, code: string): Shortcut => ({ label, mods: [], code });

export const SPOTLIGHT = cmd('Spotlight', 'Space');
export const UNDO = cmd('Undo', 'KeyZ');
export const REDO = shiftCmd('Redo', 'KeyZ');

/** What an app without a preset gets. */
export const COMMON_SHORTCUTS: readonly Shortcut[] = [SPOTLIGHT, MISSION_CONTROL, APP_EXPOSE, UNDO, REDO];

export interface AppPreset {
  id: string;
  /** Bundle ids it covers, exactly. */
  bundleIds: readonly string[];
  shortcuts: readonly Shortcut[];
}

export const APP_PRESETS: readonly AppPreset[] = [
  {
    id: 'safari',
    bundleIds: ['com.apple.Safari', 'com.apple.SafariTechnologyPreview', 'com.google.Chrome', 'org.mozilla.firefox', 'company.thebrowser.Browser', 'com.microsoft.edgemac'],
    shortcuts: [cmd('New tab', 'KeyT'), cmd('Close tab', 'KeyW'), cmd('Address', 'KeyL'), cmd('Reload', 'KeyR'), cmd('Back', 'BracketLeft'), cmd('Forward', 'BracketRight'), shiftCmd('Reopen tab', 'KeyT'), SPOTLIGHT],
  },
  {
    id: 'finder',
    bundleIds: ['com.apple.finder'],
    shortcuts: [shiftCmd('New folder', 'KeyN'), shiftCmd('Go to folder', 'KeyG'), plain('Quick Look', 'Space'), cmd('Get info', 'KeyI'), cmd('Trash', 'Backspace'), cmd('Up', 'ArrowUp'), SPOTLIGHT, MISSION_CONTROL],
  },
  {
    id: 'terminal',
    bundleIds: ['com.apple.Terminal', 'com.googlecode.iterm2', 'com.mitchellh.ghostty', 'dev.warp.Warp-Stable', 'org.alacritty', 'net.kovidgoyal.kitty', 'com.github.wez.wezterm'],
    shortcuts: [ctrl('⌃C', 'KeyC'), ctrl('⌃D', 'KeyD'), ctrl('⌃L', 'KeyL'), ctrl('⌃R', 'KeyR'), plain('Tab', 'Tab'), plain('↑', 'ArrowUp'), cmd('New tab', 'KeyT'), cmd('Clear', 'KeyK')],
  },
  {
    id: 'xcode',
    bundleIds: ['com.apple.dt.Xcode'],
    shortcuts: [cmd('Build', 'KeyB'), cmd('Run', 'KeyR'), cmd('Stop', 'Period'), shiftCmd('Open quickly', 'KeyO'), cmd('Comment', 'Slash'), cmd('Save', 'KeyS'), UNDO, REDO],
  },
  {
    id: 'keynote',
    bundleIds: ['com.apple.iWork.Keynote'],
    shortcuts: [{ label: 'Play', mods: ['Meta', 'Alt'], code: 'KeyP' }, plain('Esc', 'Escape'), plain('Next', 'ArrowRight'), plain('Previous', 'ArrowLeft'), cmd('New slide', 'KeyN'), cmd('Save', 'KeyS'), UNDO, REDO],
  },
  {
    id: 'mail',
    bundleIds: ['com.apple.mail'],
    shortcuts: [cmd('New mail', 'KeyN'), cmd('Reply', 'KeyR'), shiftCmd('Reply all', 'KeyR'), shiftCmd('Send', 'KeyD'), cmd('Delete', 'Backspace'), cmd('Search', 'KeyF'), SPOTLIGHT],
  },
  {
    id: 'notes',
    bundleIds: ['com.apple.Notes'],
    shortcuts: [cmd('New note', 'KeyN'), shiftCmd('Checklist', 'KeyL'), cmd('Bold', 'KeyB'), cmd('Italic', 'KeyI'), cmd('Search', 'KeyF'), UNDO, REDO],
  },
];

/** The shortcuts for the app in front; the common set when it is unknown or not in the table. */
export function appShortcuts(bundleId: string | null | undefined): readonly Shortcut[] {
  if (!bundleId) return COMMON_SHORTCUTS;
  return APP_PRESETS.find((p) => p.bundleIds.includes(bundleId))?.shortcuts ?? COMMON_SHORTCUTS;
}
