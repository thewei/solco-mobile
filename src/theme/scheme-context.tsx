// [INPUT]: active Scheme ('light' | 'dark') provided by RootLayout.
// [OUTPUT]: SchemeContext and useScheme() hook so mounted screens re-render on scheme changes without remounting the navigation tree.
// [POS]: src/theme bridge between RootLayout's resolved scheme and mounted screen surfaces.
// [PROTOCOL]: 变更时更新此头部，然后检查 CLAUDE.md
import { createContext, useContext } from 'react';

import type { Scheme } from './tokens';

export const SchemeContext = createContext<Scheme>('dark');

export function useScheme(): Scheme {
  return useContext(SchemeContext);
}
