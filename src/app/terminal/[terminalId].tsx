// [INPUT]: a terminal id (+ instance, title) from Chat's menu or the Workspace page and the Go Host v3 terminal stream.
// [OUTPUT]: The terminal page (designs/mobile-t3-redesign `terminal`): a `Screen` bar ("Terminal", the Workspace + who holds the grid as
//           subtitle, a ⋮ menu: Terminals / Font & theme / History / Open changes / Copy output / Reconnect / Give back to the Mac),
//           the libghostty grid, and ONE bar row for a plain shell: a toggle button + either the growing line composer with Send or the
//           scrolling key strip (Esc Tab Ctrl Alt ^C arrows Home End PgUp PgDn, Fn = F1-F12, symbols) — Snippets live in the ⋮ menu (an agent
//           pane keeps its key row over the Chat composer instead: TerminalAgentComposer), a Latest pill while scrolled back, a Connecting… face, and Banners for a dropped
//           stream (Reconnect), the Mac taking the terminal back (Take over) and a terminal that is gone (4404).
//           With capability terminalControl the terminal opens already taken over (mode=control, 2026-11-07 user decision): the PTY
//           follows the phone's grid and scrolling is the controller's (Android: patched view reports lines; iOS: the rail).
//           The Mac taking it back or a late reconnect falls back to watching; the key row and composer then stay hidden until Take over.
// [POS]: Terminal surface. Herdr's observer is only a top-left window onto the Mac pane's own screen (no reflow, no
//        cursor follow), so while only watching on Android — once the Host's `pane` message names the Mac pane's grid — the view pins
//        its grid to it and pans over it (patched expo-libghostty `fixedGrid`); in a takeover the phone owns its grid, so a keyboard
//        change just restarts the stream with a full first frame (resize debounced 250 ms). Reconnects with a capped backoff; a 4404
//        close ends the session. Safe area and keyboard ride the shared safe-area-context SafeAreaView + KeyboardInset.
// [PROTOCOL]: 变更时更新此头部，然后检查 ../CLAUDE.md
import * as Clipboard from 'expo-clipboard';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Platform, Pressable, StyleSheet, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Text } from 'tamagui';

import { Banner } from '@/components/banner';
import { EmptyState } from '@/components/empty-state';
import { Icon } from '@/components/icon';
import { KeyboardInset } from '@/components/keyboard-inset';
import { Menu, MenuItem, MenuRule } from '@/components/menu';
import { Screen } from '@/components/screen';
import { useToast } from '@/components/toast';
import type { NativeTerminalHandle } from '@/components/ghostty-terminal';
import { TerminalAgentComposer } from '@/components/terminal-agent-composer';
import { TerminalKeyRow } from '@/components/terminal-key-row';
import { TerminalSnippetsSheet } from '@/components/terminal-snippets-sheet';
import { TerminalStyleSheet } from '@/components/terminal-style-sheet';
import { TerminalSwitchSheet } from '@/components/terminal-switch-sheet';
import { workspaceOfTerminal } from '@/features/host/git-model';
import { agentPaneOfTerminal, flattenPanes, paneRoute, type FlatPane } from '@/features/host/pane-model';
import { useGitStatus, useHostInstance, useTreeV3 } from '@/features/host/queries-v3';
import { historyFailure, tailLines } from '@/features/host/terminal-history-model';
import type { TerminalSession } from '@/lib/host-client-v3';
import { useHostV3 } from '@/lib/host-v3-provider';
import { adoptPaneGrid } from '@/lib/pane-grid';
import { composeTyped, consumeMod, countDraftLines, cycleMod, encodeTerminalPaste, hardwareKeyInput, ignoresMods, isMultilineDraft, keyInput, nextRecentIndex, nextScrollOffset, normalizePasteText, type ModState } from '@/lib/terminal-keys';
import { clampFontSize, DEFAULT_PREFS, snapshotTheme, TERMINAL_THEMES, type TerminalThemeName } from '@/lib/terminal-prefs';
import { loadPrefs, readBlob, savePrefs, writeBlob } from '@/lib/local-stores';
import { addSnippet, getRecent, parseSnippets, removeSnippet, rememberLine, serializeSnippets, type Snippet } from '@/lib/terminal-snippets';
import { IconArrowDown, IconCornerDownLeft, IconDotsVertical, IconHistory, IconKeyboard, IconLoader2, IconSend, IconTerminal2, IconTextCaption, IconX } from '@/theme/glyphs';
import { colors, type as typeScale } from '@/theme/tokens';

// The renderer is native-only (expo-libghostty) — never in web bundles.
const LazyGhosttyTerminal = Platform.OS !== 'web'
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  ? require('@/components/ghostty-terminal').default as typeof import('@/components/ghostty-terminal').default
  : null;

const RESIZE_DEBOUNCE_MS = 250;
const RECONNECT_BASE_MS = 500;
const RECONNECT_CAP_MS = 8_000;
const TAKEOVER_FIT_MS = 400;
const SEND_DEBOUNCE_MS = 120;
// A dropped takeover reconnects as a takeover (every retry of the normal backoff) only within this long after the
// drop: later, the Mac user may have taken the terminal back on purpose, so it settles for observing.
const CONTROL_RESUME_WINDOW_MS = 20_000;

type Phase = 'connecting' | 'live' | 'reconnecting' | 'gone';

export default function TerminalScreen() {
  const router = useRouter();
  const { client, connection } = useHostV3();
  const { bootstrap } = useHostInstance();
  const params = useLocalSearchParams<{ terminalId: string; instance?: string; title?: string }>();
  const terminalId = Array.isArray(params.terminalId) ? params.terminalId[0] : params.terminalId;
  const instance = (Array.isArray(params.instance) ? params.instance[0] : params.instance) ?? '';
  const paramTitle = (Array.isArray(params.title) ? params.title[0] : params.title) ?? '';
  const { toast, show } = useToast();

  const terminalRef = useRef<NativeTerminalHandle>(null);
  const sessionRef = useRef<TerminalSession | null>(null);
  const gridRef = useRef<{ cols: number; rows: number } | null>(null);
  // The grid the running stream was opened/restarted at, and the Mac pane's grid once the Host reports it (Android pins the view to it).
  const openedGrid = useRef<{ cols: number; rows: number } | null>(null);
  const [paneGrid, setPaneGrid] = useState<{ cols: number; rows: number } | null>(null);
  const paneGridRef = useRef<{ cols: number; rows: number } | null>(null);
  const resizeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reconnectTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const attempts = useRef(0);
  // 'control' only between an explicit Take over and the next close/give back; the stream opens in whichever mode this says.
  const modeRef = useRef<'observe' | 'control'>('observe');
  // Set by Take over until the view reports the fitted grid the controller should take (see takeOver).
  const takeoverWait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const controlDroppedAt = useRef<number | null>(null);
  const [controlling, setControlling] = useState(false);
  // Opening a terminal takes it over (the PTY follows the phone's width, scrolling is Herdr's) when the Host can.
  const autoControlTried = useRef(false);
  const canControlRef = useRef(false);
  // A herdr-core instance has no takeover (the Host marks it kind "core"): its terminal is watched at its own grid and typed into.
  const instanceKind = bootstrap.data?.instances.find((item) => item.id === instance)?.kind;
  canControlRef.current = bootstrap.data?.capabilities.terminalControl === true && instanceKind !== 'core';
  const stopped = useRef(false);
  // Bumped by every open; a closed session's late callbacks (resize restart, a newer open) are ignored.
  const generation = useRef(0);

  const [phase, setPhase] = useState<Phase>('connecting');
  // True from the Mac taking the terminal back until this phone takes it over again (names the banner).
  const [macTookBack, setMacTookBack] = useState(false);
  const composerInputRef = useRef<TextInput>(null);
  const [inputMode, setInputMode] = useState<'compose' | 'direct'>('compose');
  const [draft, setDraft] = useState('');
  const [recentIdx, setRecentIdx] = useState(-1);
  const [composerFocused, setComposerFocused] = useState(false);
  // Takeover mouse mode (key row ‘Mouse’): one finger drives the program's mouse instead of scrolling.
  const [mouseMode, setMouseMode] = useState(false);
  const [ctrlState, setCtrlState] = useState<ModState>('off');
  const [altState, setAltState] = useState<ModState>('off');
  const ctrlArmed = ctrlState !== 'off';
  const altArmed = altState !== 'off';
  const [atLive, setAtLive] = useState(true);
  const scrollBackLinesRef = useRef(0);
  // Font size and color theme are remembered across opens; the first render waits for the stored values. `prefs.fontSize`
  // is what the view is told; a pinch moves the native size on its own, so it only updates `liveFont` (what the menu shows
  // and what is saved) and never re-sets the prop mid-gesture.
  const [prefs, setPrefs] = useState<{ fontSize: number; theme: TerminalThemeName } | null>(null);
  const liveFont = useRef(DEFAULT_PREFS.fontSize);
  const themeRef = useRef<TerminalThemeName>(DEFAULT_PREFS.theme);
  const fontSaveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [menuOpen, setMenuOpen] = useState(false);
  const [switchOpen, setSwitchOpen] = useState(false);
  const [styleOpen, setStyleOpen] = useState(false);
  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [snippets, setSnippets] = useState<Snippet[]>([]);
  useEffect(() => {
    let alive = true;
    void loadPrefs().then((loaded) => {
      if (!alive) return;
      liveFont.current = loaded.fontSize;
      themeRef.current = loaded.theme;
      setPrefs(loaded);
    });
    void readBlob('snippets').then((raw) => alive && setSnippets(parseSnippets(raw)));
    return () => {
      alive = false;
      clearTimeout(fontSaveTimer.current);
    };
  }, []);
  const persistPrefs = useCallback(() => {
    clearTimeout(fontSaveTimer.current);
    fontSaveTimer.current = setTimeout(() => void savePrefs({ fontSize: liveFont.current, theme: themeRef.current }), 400);
  }, []);
  const onFontSize = useCallback(
    (size: number) => {
      liveFont.current = size;
      persistPrefs();
    },
    [persistPrefs],
  );
  const setFontFromMenu = (size: number) => {
    const next = clampFontSize(size);
    liveFont.current = next;
    setPrefs((p) => (p ? { ...p, fontSize: next } : p));
    persistPrefs();
  };
  const setThemeFromMenu = (name: TerminalThemeName) => {
    themeRef.current = name;
    setPrefs((p) => (p ? { ...p, theme: name } : p));
    persistPrefs();
  };
  const updateSnippets = (next: Snippet[]) => {
    setSnippets(next);
    void writeBlob('snippets', serializeSnippets(next));
  };
  const tree = useTreeV3(instance || null);
  const panes = tree.data ? flattenPanes(tree.data.workspaces) : [];
  const workspace = workspaceOfTerminal(tree.data?.workspaces ?? [], terminalId ?? '');
  // An agent's TUI gets the Chat page's composer under it (model/effort chips, suggestions, attachments, queue); a plain shell keeps the line field.
  const agentPane = agentPaneOfTerminal(panes, terminalId ?? '', bootstrap.data?.capabilities.chat === true);
  const workspaceLabel = workspace?.label ?? paramTitle;
  const hostName = connection?.name || bootstrap.data?.hostName || 'the computer';
  const switchTo = (item: FlatPane) => {
    setSwitchOpen(false);
    router.replace(paneRoute(item.pane, instance, bootstrap.data?.capabilities.chat === true));
  };

  // The reconnect timer fires later: it must open with the client of that moment, not the one it was armed with.
  const openRef = useRef<() => void>(() => undefined);
  const open = useCallback(() => {
    const grid = gridRef.current;
    if (!client || !terminalId || !grid || stopped.current) return;
    if (!autoControlTried.current && canControlRef.current) {
      autoControlTried.current = true;
      modeRef.current = 'control';
    }
    if (modeRef.current === 'control' && controlDroppedAt.current !== null && Date.now() - controlDroppedAt.current > CONTROL_RESUME_WINDOW_MS) {
      modeRef.current = 'observe';
      controlDroppedAt.current = null;
      show('Phone control ended; watching instead.');
    }
    sessionRef.current?.close();
    const mine = ++generation.current;
    openedGrid.current = grid;
    sessionRef.current = client.openTerminal(instance, terminalId, grid, {
      onEvent(event) {
        if (mine !== generation.current) return;
        if (event.kind === 'control') {
          setControlling(event.on);
          if (!event.on) {
            modeRef.current = 'observe';
            if (event.reason === 'taken_over') setMacTookBack(true);
          }
        } else if (event.kind === 'pane') {
          const decision = adoptPaneGrid(Platform.OS, openedGrid.current, { cols: event.cols, rows: event.rows });
          if (!decision.fixed) return;
          paneGridRef.current = decision.fixed;
          gridRef.current = decision.fixed;
          clearTimeout(resizeTimer.current); // a debounced fit-resize armed before the pane grid was known must not undo it
          setPaneGrid(decision.fixed);
          if (decision.resize) {
            openedGrid.current = decision.fixed;
            sessionRef.current?.resize(decision.fixed);
          }
        } else if (event.kind === 'frame') {
          attempts.current = 0;
          controlDroppedAt.current = null;
          setPhase('live');
          terminalRef.current?.write(event.frame.bytes, { full: event.frame.full });
        } else if (event.kind === 'input-error') {
          show(event.message ?? (event.code === 'refused' ? 'That input was refused.' : 'Input was not accepted.'));
        }
      },
      onClose({ gone }) {
        if (mine !== generation.current) return;
        sessionRef.current = null;
        if (stopped.current) return;
        // The Host releases a controller when its socket closes. A drop while the user held control (not the Mac
        // taking it back, not Give back — both set observe first) resumes control; open() settles for observing once the window passes.
        setControlling(false);
        if (modeRef.current === 'control') controlDroppedAt.current ??= Date.now();
        if (gone) modeRef.current = 'observe';
        if (gone) {
          setPhase('gone');
          return;
        }
        setPhase('reconnecting');
        attempts.current += 1;
        const delay = Math.min(RECONNECT_BASE_MS * 2 ** (attempts.current - 1), RECONNECT_CAP_MS);
        reconnectTimer.current = setTimeout(() => openRef.current(), delay);
      },
    }, { control: modeRef.current === 'control' });
  }, [client, instance, terminalId, show]);
  openRef.current = open;

  // Take over: drop the Mac-pane pin so the view fits the phone, then open a control stream at that fitted grid.
  const takeOver = useCallback(() => {
    setMacTookBack(false);
    modeRef.current = 'control';
    paneGridRef.current = null;
    setPaneGrid(null);
    clearTimeout(resizeTimer.current);
    clearTimeout(takeoverWait.current);
    // onResize opens it as soon as the view reports the fitted grid; this is the fallback when the fit did not change.
    takeoverWait.current = setTimeout(() => {
      takeoverWait.current = undefined;
      const fitted = terminalRef.current?.getGeometry();
      if (fitted) gridRef.current = fitted;
      open();
    }, TAKEOVER_FIT_MS);
  }, [open]);
  // A cold start (deep link) can open the stream before the capabilities arrive: take over as soon as they say so.
  const canControl = bootstrap.data?.capabilities.terminalControl === true && instanceKind !== 'core';
  useEffect(() => {
    if (!canControl || autoControlTried.current || !gridRef.current) return;
    autoControlTried.current = true;
    takeOver();
  }, [canControl, takeOver]);
  const giveBack = () => {
    modeRef.current = 'observe';
    clearTimeout(takeoverWait.current);
    takeoverWait.current = undefined;
    setControlling(false);
    open(); // closes the control stream (the Host restores the Mac's size) and observes again
  };

  useEffect(() => {
    stopped.current = false;
    return () => {
      stopped.current = true;
      clearTimeout(resizeTimer.current);
      clearTimeout(reconnectTimer.current);
      clearTimeout(takeoverWait.current);
      sessionRef.current?.close();
      sessionRef.current = null;
    };
  }, []);

  // The renderer reports its fitted grid on ready and on every layout change (keyboard, rotation).
  const onResize = useCallback(
    (cols: number, rows: number) => {
      // Pinned to the Mac pane's grid: the view's own fit no longer drives the stream.
      if (paneGridRef.current) return;
      const first = gridRef.current === null;
      gridRef.current = { cols, rows };
      if (takeoverWait.current) {
        clearTimeout(takeoverWait.current);
        takeoverWait.current = undefined;
        open();
        return;
      }
      if (first) {
        open();
        return;
      }
      clearTimeout(resizeTimer.current);
      resizeTimer.current = setTimeout(() => sessionRef.current?.resize(paneGridRef.current ?? { cols, rows }), RESIZE_DEBOUNCE_MS);
    },
    [open],
  );

  const mouseEvent = useCallback((action: 'down' | 'drag' | 'up', col: number, row: number) => {
    sessionRef.current?.mouse(action, col, row);
  }, []);
  useEffect(() => {
    if (!controlling) {
      setMouseMode(false);
      scrollBackLinesRef.current = 0;
      setAtLive(true);
    }
  }, [controlling]);
  const tapCell = useCallback((col: number, row: number) => {
    sessionRef.current?.tap(col, row);
  }, []);
  const scrollLines = useCallback((lines: number) => {
    const next = nextScrollOffset(scrollBackLinesRef.current, lines);
    scrollBackLinesRef.current = next;
    setAtLive(next === 0);
    sessionRef.current?.scroll(lines);
  }, []);
  const markAtLive = useCallback(() => {
    if (scrollBackLinesRef.current > 0) {
      scrollBackLinesRef.current = 0;
      setAtLive(true);
    }
  }, []);
  const jumpToLatest = useCallback(() => {
    const offset = scrollBackLinesRef.current;
    scrollBackLinesRef.current = 0;
    setAtLive(true);
    sessionRef.current?.scrollToBottom(offset);
    terminalRef.current?.toLive();
  }, []);
  const pasteClipboard = useCallback(async () => {
    setMenuOpen(false);
    const raw = await Clipboard.getStringAsync();
    const encoded = encodeTerminalPaste(raw ?? '');
    if (!encoded) {
      show('Clipboard is empty');
      return;
    }
    // herdr-core has no paste-without-Enter RPC: place clipboard text in the composer so multiline/Unicode/symbols
    // submit safely via terminal.send when the user taps Send (never auto-executing pasted commands).
    if (instanceKind === 'core') {
      setInputMode('compose');
      setRecentIdx(-1);
      setDraft((prev) => (prev ? `${prev}${encoded}` : encoded));
      setTimeout(() => composerInputRef.current?.focus(), 0);
      show('Pasted to composer — tap Send to submit');
      return;
    }
    const sent = sessionRef.current?.sendInput({ text: encoded });
    if (sent === false) {
      show('Clipboard text is too long to paste.');
      return;
    }
    markAtLive();
    show('Pasted');
  }, [instanceKind, markAtLive, show]);
  const toggleInputMode = useCallback(() => {
    setInputMode((prev) => {
      const next = prev === 'compose' ? 'direct' : 'compose';
      if (next === 'direct') {
        composerInputRef.current?.blur();
        show(
          instanceKind === 'core'
            ? 'Direct mode · Tap terminal to type (basic ASCII & keys on herdr-core)'
            : 'Direct mode · Tap terminal to type',
        );
      } else {
        setTimeout(() => composerInputRef.current?.focus(), 0);
      }
      return next;
    });
  }, [instanceKind, show]);
  const sendKey = (key: string) => {
    const input = keyInput(key, { ctrl: ctrlArmed, alt: altArmed });
    // Esc/Tab/^C, the paging literals and F-keys ignore the sticky modifiers, so they stay armed for the next real key.
    if (!ignoresMods(key)) {
      setCtrlState((s) => consumeMod(s));
      setAltState((s) => consumeMod(s));
    }
    sessionRef.current?.sendInput(input);
    markAtLive();
  };
  const toggleMod = (mod: 'ctrl' | 'alt') => (mod === 'ctrl' ? setCtrlState((s) => cycleMod(s)) : setAltState((s) => cycleMod(s)));
  // A multiline field submits from both the Enter key event and the IME action on some keyboards: one tap sends once.
  const lastSendAt = useRef(0);
  // Suppresses the stray '\t' TextInput inserts right after hardware Tab was forwarded on an empty draft.
  const suppressNextTabRef = useRef(false);
  const sendLine = () => {
    const now = Date.now();
    if (now - lastSendAt.current < SEND_DEBOUNCE_MS) return;
    lastSendAt.current = now;
    setCtrlState((s) => consumeMod(s));
    setAltState((s) => consumeMod(s));
    if (!draft) {
      sessionRef.current?.sendInput({ keys: ['enter'] });
      markAtLive();
      return;
    }
    const sent = sessionRef.current?.sendInput({ text: encodeTerminalPaste(draft), keys: ['enter'] });
    if (sent === false) show('That line is too long to send.');
    else {
      rememberLine(draft);
      setDraft('');
      setRecentIdx(-1);
      markAtLive();
    }
  };
  const runLine = (text: string) => {
    setSnippetsOpen(false);
    if (sessionRef.current?.sendInput({ text: encodeTerminalPaste(text), keys: ['enter'] }) === false) show('That line is too long to send.');
    else {
      rememberLine(text);
      markAtLive();
    }
  };
  const recallRecent = () => {
    const recent = getRecent();
    const next = nextRecentIndex(recentIdx, recent.length);
    const value = next >= 0 ? recent[next] : undefined;
    if (value === undefined) return;
    setRecentIdx(next);
    setDraft(value);
  };
  const insertNewline = () => {
    setRecentIdx(-1);
    setDraft((prev) => `${prev}\n`);
  };
  const clearDraft = () => {
    setRecentIdx(-1);
    setDraft('');
  };

  const keyRow = (
    <TerminalKeyRow
      ctrlState={ctrlState}
      altState={altState}
      onToggleMod={toggleMod}
      onKey={sendKey}
      onPaste={() => void pasteClipboard()}
      mouse={controlling ? { armed: mouseMode, onToggle: () => setMouseMode((on) => !on) } : undefined}
      mode={agentPane ? { direct: inputMode === 'direct', onToggle: toggleInputMode } : undefined}
    />
  );
  const hasText = draft.trim() !== '';
  const draftLines = countDraftLines(draft);
  const multilineDraft = isMultilineDraft(draft);
  const hasRecent = getRecent().length > 0;
  // A plain shell has one bar row (2026-12-06): this button swaps what fills it — the line field + Send, or the scrolling keys.
  // The two never need the full row at once: a line is typed with the keyboard up, the keys with it down (tap the terminal to type).
  const keysShown = inputMode === 'direct';
  const modeToggle = (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={keysShown ? 'Type a line' : 'Show keys'}
      accessibilityState={{ selected: keysShown }}
      onPress={toggleInputMode}
      style={({ pressed }) => ({ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.navIndicator : colors.surfaceRaised })}>
      <Icon as={keysShown ? IconTextCaption : IconKeyboard} size="lg" tone={keysShown ? 'accent' : 'text'} />
    </Pressable>
  );
  const composer = (
    <>
      <View
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: 'row',
          alignItems: 'flex-end',
          gap: 2,
          borderRadius: 24,
          backgroundColor: colors.composer,
          borderWidth: 1,
          borderColor: composerFocused ? colors.borderStrong : colors.composerBorder,
          paddingLeft: 14,
          paddingRight: 6,
        }}>
        <TextInput
          ref={composerInputRef}
          accessibilityLabel="Type a line"
          value={draft}
          onChangeText={(text) => {
            if (suppressNextTabRef.current && text === '\t') {
              suppressNextTabRef.current = false;
              return;
            }
            suppressNextTabRef.current = false;
            setRecentIdx(-1);
            setDraft(normalizePasteText(text));
          }}
          onKeyPress={({ nativeEvent }) => {
            const hw = hardwareKeyInput(nativeEvent.key, { ctrl: ctrlArmed, alt: altArmed }, draft === '');
            if (!hw) return;
            if (nativeEvent.key === 'Tab' && draft === '') {
              suppressNextTabRef.current = true;
            }
            setCtrlState((s) => consumeMod(s));
            setAltState((s) => consumeMod(s));
            sessionRef.current?.sendInput(hw);
            markAtLive();
          }}
          onFocus={() => setComposerFocused(true)}
          onBlur={() => setComposerFocused(false)}
          onSubmitEditing={multilineDraft ? undefined : sendLine}
          multiline
          submitBehavior={multilineDraft ? 'newline' : 'submit'}
          autoCapitalize="none"
          autoCorrect={false}
          placeholder={multilineDraft ? 'Tap Send to submit' : 'Type a line, then send'}
          placeholderTextColor={colors.textMuted}
          returnKeyType={multilineDraft ? 'default' : 'send'}
          style={{
            flex: 1,
            minWidth: 0,
            minHeight: composerFocused ? 48 : 36,
            maxHeight: 104,
            paddingVertical: composerFocused ? 11.5 : 8,
            color: colors.text,
            fontSize: typeScale.body.fontSize,
            lineHeight: typeScale.body.lineHeight,
          }}
        />
        <View style={{ flexDirection: 'row', alignItems: 'center', height: composerFocused ? 48 : 36, gap: 2 }}>
          {draft === '' && hasRecent ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Recall recent command"
              onPress={recallRecent}
              style={({ pressed }) => ({ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.navIndicator : 'transparent' })}>
              <Icon as={IconHistory} size="sm" tone="muted" />
            </Pressable>
          ) : null}
          {multilineDraft ? (
            <Text color={colors.textMuted} fontSize={typeScale.micro.fontSize} lineHeight={16} fontWeight="600" paddingHorizontal={4}>
              {draftLines}L
            </Text>
          ) : null}
          {draft !== '' && composerFocused ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Insert newline"
              onPress={insertNewline}
              style={({ pressed }) => ({ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.navIndicator : 'transparent' })}>
              <Icon as={IconCornerDownLeft} size="sm" tone="muted" />
            </Pressable>
          ) : null}
          {draft !== '' ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="Clear draft"
              onPress={clearDraft}
              style={({ pressed }) => ({ width: 30, height: 30, borderRadius: 15, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.navIndicator : 'transparent' })}>
              <Icon as={IconX} size="sm" tone="muted" />
            </Pressable>
          ) : null}
        </View>
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Send line"
        onPress={sendLine}
        style={{ width: 48, height: 48, borderRadius: 24, alignItems: 'center', justifyContent: 'center', backgroundColor: hasText ? colors.accent : colors.accentDim }}>
        <Icon as={IconSend} size="lg" tone="onAccent" />
      </Pressable>
    </>
  );

  const Terminal = LazyGhosttyTerminal;
  const gone = phase === 'gone';
  // Only a Host that can hand out control watches read-only after losing it; one that cannot (the resident Host) keeps typing on its observe stream.
  const watching = canControl && !controlling && phase === 'live';
  // The design's dropped-stream page is the banner over the output: keys and composer return with the live stream.
  const typing = phase === 'live' && !watching;
  const themeName = prefs?.theme ?? DEFAULT_PREFS.theme;
  const theme = useMemo(() => snapshotTheme(TERMINAL_THEMES[themeName]), [themeName]);

  const reviewWorkspace = bootstrap.data?.capabilities.git === true ? workspace : null;
  const changes = useGitStatus(instance, reviewWorkspace?.id ?? '', reviewWorkspace !== null);
  const changedCount = changes.data?.repo ? changes.data.files.length : undefined;

  const reconnect = () => {
    setMenuOpen(false);
    clearTimeout(reconnectTimer.current);
    attempts.current = 0;
    open();
  };
  // Copy output = the Host's retained history text (the libghostty view cannot hand its screen back); only where the Host serves it.
  const copyOutput = async (recentLines?: number) => {
    setMenuOpen(false);
    try {
      const history = await client?.terminalHistory(instance, terminalId ?? '');
      const text = recentLines ? tailLines(history?.text ?? '', recentLines) : (history?.text ?? '');
      if (!text) return show('Nothing to copy');
      await Clipboard.setStringAsync(text);
      show(recentLines ? `Last ${recentLines} lines copied` : 'Output copied');
    } catch (error) {
      show(historyFailure(error));
    }
  };
  const later = (fn: () => void) => () => {
    setMenuOpen(false);
    fn();
  };

  return (
    <Screen
      back
      title="Terminal"
      subtitle={Terminal ? ([workspaceLabel, controlling ? 'on this phone' : watching ? 'watching the Mac' : ''].filter(Boolean).join(' · ') || undefined) : undefined}
      actions={Terminal ? [{ icon: IconDotsVertical, label: 'More', onPress: () => setMenuOpen(true) }] : []}>
      <SafeAreaView edges={['bottom']} style={{ flex: 1, backgroundColor: colors.chrome }}>
        <KeyboardInset>
          {phase === 'reconnecting' ? <Banner tone="bad" text="Terminal disconnected. The Mac may have gone to sleep." action="Reconnect" onAction={reconnect} /> : null}
          {watching ? <Banner text={macTookBack ? 'The Mac took this terminal back.' : 'Watching the Mac. Take over to type here.'} action="Take over" onAction={takeOver} /> : null}
          <View style={{ flex: 1, backgroundColor: theme.background, paddingTop: 12, paddingHorizontal: 14 }}>
            {Terminal && prefs !== null ? (
              <Terminal
                ref={terminalRef}
                fontSize={prefs.fontSize}
                themeColors={theme}
                onFontSize={onFontSize}
                onInput={(data) => {
                  const chord = composeTyped(data, { ctrl: ctrlArmed, alt: altArmed });
                  if (chord) {
                    setCtrlState((s) => consumeMod(s));
                    setAltState((s) => consumeMod(s));
                  }
                  sessionRef.current?.sendInput(chord ?? { text: data });
                  markAtLive();
                }}
                onResize={onResize}
                fixedGrid={paneGrid}
                onScrollLines={controlling ? scrollLines : null}
                onTap={controlling ? tapCell : null}
                onMouse={controlling && mouseMode ? mouseEvent : null}
                onScrollBottom={setAtLive}
              />
            ) : null}
            {!atLive && phase !== 'connecting' ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="Jump to latest"
                onPress={jumpToLatest}
                style={({ pressed }) => ({
                  position: 'absolute',
                  bottom: 12,
                  right: 12,
                  width: 36,
                  height: 36,
                  borderRadius: 18,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: pressed ? colors.navIndicator : colors.surface,
                  borderWidth: 1,
                  borderColor: colors.borderStrong,
                })}>
                <Icon as={IconArrowDown} size="md" tone="text" />
              </Pressable>
            ) : null}
          </View>

          {/* Keys and the line field only while this phone can type: the design's disconnected / watching page is the banner over the output. */}
          {typing && agentPane ? (
            <>
              <View style={{ paddingHorizontal: 12, paddingTop: 8, paddingBottom: inputMode === 'direct' ? 10 : 4, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.chrome }}>{keyRow}</View>
              {inputMode === 'compose' ? (
                <View style={{ paddingTop: 4, backgroundColor: colors.chrome }}>
                  <TerminalAgentComposer instance={instance} pane={agentPane.paneId} agentStatus={agentPane.agent?.status} onFocusChange={setComposerFocused} />
                </View>
              ) : null}
            </>
          ) : null}
          {typing && !agentPane ? (
            <View style={{ flexDirection: 'row', alignItems: keysShown ? 'center' : 'flex-end', gap: 6, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 12, borderTopWidth: 1, borderTopColor: colors.border, backgroundColor: colors.chrome }}>
              {modeToggle}
              {keysShown ? <View style={{ flex: 1, minWidth: 0 }}>{keyRow}</View> : composer}
            </View>
          ) : null}
        </KeyboardInset>
      </SafeAreaView>
      {/* Web has no native libghostty renderer: show a clear platform notice instead of an endless Connecting spinner. */}
      {!Terminal ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.canvas }]}>
          <EmptyState
            icon={IconTerminal2}
            title="Terminal is not available on Web"
            text="The live terminal requires the Solco iOS or Android app."
            action="Go back"
            onAction={() => (router.canGoBack() ? router.back() : router.replace('/'))}
          />
        </View>
      ) : null}
      {/* A closed terminal is the design's `gone` page: an empty card with the way back. */}
      {Terminal && gone ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.canvas }]}>
          <EmptyState icon={IconTerminal2} title="This terminal no longer exists" text="It was closed on the Mac." action="Back to list" onAction={() => router.back()} />
        </View>
      ) : null}
      {/* Over the whole card, not the safe-area body: the design centres "Connecting…" on the card. */}
      {Terminal && phase === 'connecting' ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.canvas }]}>
          <EmptyState spin icon={IconLoader2} title="Connecting…" text={`Opening the terminal on ${hostName}.`} />
        </View>
      ) : null}
      {toast}
      <Menu visible={menuOpen} onClose={() => setMenuOpen(false)}>
        <MenuItem label="Terminals" detail={panes.length > 0 ? String(panes.length) : undefined} onPress={later(() => setSwitchOpen(true))} />
        {reviewWorkspace ? (
          <MenuItem
            label="Open changes"
            detail={changedCount ? `${changedCount} ${changedCount === 1 ? 'file' : 'files'}` : undefined}
            onPress={later(() => router.push({ pathname: '/changes/[workspaceId]', params: { workspaceId: reviewWorkspace.id, instance, title: reviewWorkspace.label } }))}
          />
        ) : null}
        {canControl && phase === 'live' ? (
          controlling ? <MenuItem label="Give back to the Mac" onPress={later(giveBack)} /> : <MenuItem label="Take over on this phone" onPress={later(takeOver)} />
        ) : null}
        <MenuRule />
        <MenuItem label="Font & theme" onPress={later(() => setStyleOpen(true))} />
        {bootstrap.data?.capabilities.terminalHistory === true ? (
          <MenuItem label="History" onPress={later(() => router.push({ pathname: '/terminal/history', params: { terminalId: terminalId ?? '', instance, title: workspaceLabel } }))} />
        ) : null}
        {typing && !agentPane ? <MenuItem label="Snippets" onPress={later(() => setSnippetsOpen(true))} /> : null}
        {typing ? <MenuItem label="Paste clipboard" onPress={() => void pasteClipboard()} /> : null}
        {bootstrap.data?.capabilities.terminalHistory === true ? <MenuItem label="Copy last 50 lines" onPress={() => void copyOutput(50)} /> : null}
        {bootstrap.data?.capabilities.terminalHistory === true ? <MenuItem label="Copy full output" onPress={() => void copyOutput()} /> : null}
        <MenuItem label="Reconnect" onPress={reconnect} />
      </Menu>
      <TerminalSwitchSheet visible={switchOpen} onClose={() => setSwitchOpen(false)} panes={panes} currentTerminalId={terminalId ?? ''} onSwitch={switchTo} />
      <TerminalStyleSheet
        visible={styleOpen}
        onClose={() => setStyleOpen(false)}
        fontSize={Math.round(liveFont.current)}
        onFontSize={setFontFromMenu}
        theme={prefs?.theme ?? DEFAULT_PREFS.theme}
        onTheme={setThemeFromMenu}
      />
      <TerminalSnippetsSheet
        visible={snippetsOpen}
        onClose={() => setSnippetsOpen(false)}
        snippets={snippets}
        recent={getRecent()}
        draft={draft}
        onPick={(text) => {
          setDraft(text);
          setSnippetsOpen(false);
          if (inputMode === 'direct') toggleInputMode();
        }}
        onRun={runLine}
        onSave={(text) => updateSnippets(addSnippet(snippets, text, `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`))}
        onRemove={(id) => updateSnippets(removeSnippet(snippets, id))}
      />
    </Screen>
  );
}
