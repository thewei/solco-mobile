// [INPUT]: active Scheme ('light' | 'dark') provided by RootLayout.
// [OUTPUT]: SchemeContext, useScheme() and SchemeBoundary, so mounted screens repaint on a scheme change without remounting the navigation tree.
// [POS]: src/theme bridge between RootLayout's resolved scheme and mounted screen surfaces. Components read `colors` while
//        they render and subscribe to nothing, and React Compiler (app.config.ts `reactCompiler`) caches the JSX and style
//        objects of any component whose inputs did not change: `colors.x` is a getter on a global, so it is not an input.
//        A mounted component therefore keeps the old palette through a scheme change, even when it re-renders (2026-12-06:
//        system went dark at dusk and half the pages and the tab bar stayed light). A component only repaints by being
//        created anew, so SchemeBoundary (the navigators' `screenLayout`) keys each mounted screen's content by the scheme,
//        and the few components that live outside a screen (tab bar, route notice, root and scene backgrounds) are keyed or
//        read `palettes[scheme]` at the place that owns `scheme`. Navigator state is never keyed: it would reset the stack.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { createContext, Fragment, useContext, type ReactNode } from 'react';

import type { Scheme } from './tokens';

export const SchemeContext = createContext<Scheme>('dark');

export function useScheme(): Scheme {
  return useContext(SchemeContext);
}

/**
 * Wraps one screen's content in a Fragment keyed by the scheme. A scheme change then remounts that content so every
 * `colors` read runs again (a plain re-render would skip it: the children are the same element object). The navigator
 * itself is not keyed, because remounting a navigator clears its state (the stack, the selected tab).
 */
export function SchemeBoundary({ children }: { children: ReactNode }) {
  const scheme = useScheme();
  return <Fragment key={scheme}>{children}</Fragment>;
}
