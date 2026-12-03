// Layout regressions that only show on a phone: a shared control whose root uses the `flex: 1` shorthand collapses to a line when a
// page puts it in a column (flex-basis 0 beats `height`). 2026-12-03: the Feedback search box.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

/** Controls a page may place in a row (an app bar) or a column (a page body). */
const PLACEABLE = ['search-field.tsx'];

/** The first `style={{ … }}` object of the file: the control's root. */
function rootStyle(source: string): string {
  const start = source.indexOf('style={{');
  if (start < 0) return '';
  let depth = 0;
  for (let i = start + 'style={'.length; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return source.slice(start);
}

describe('placeable shared controls', () => {
  it.each(PLACEABLE)('%s root does not use the flex: 1 shorthand', (file) => {
    const root = rootStyle(readFileSync(join(__dirname, file), 'utf8'));
    expect(root).not.toBe('');
    expect(root).not.toMatch(/\bflex:\s*1\b/);
    expect(root).toMatch(/flexBasis:\s*'auto'/);
  });
});
