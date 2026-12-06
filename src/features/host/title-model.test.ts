import { describe, expect, it } from 'vitest';

import { cleanTitle } from './title-model';

describe('cleanTitle', () => {
  it('drops a request label an agent put in front of the real title', () => {
    expect(cleanTitle('Unspecified request: /think commit the code')).toBe('/think commit the code');
    expect(cleanTitle('Request - Fix the parser')).toBe('Fix the parser');
    expect(cleanTitle('Task：整理文档')).toBe('整理文档');
  });

  it('keeps the first line only, collapses spaces, strips quotes, markdown marks and the final full stop', () => {
    expect(cleanTitle('  # Fix   the parser.\nsecond line')).toBe('Fix the parser');
    expect(cleanTitle('"Refactor the router"')).toBe('Refactor the router');
    expect(cleanTitle('**Ship it**')).toBe('Ship it');
    expect(cleanTitle('收尾。')).toBe('收尾');
  });

  it('leaves an honest title alone, including a colon inside it', () => {
    expect(cleanTitle('Shell Command Execution and Safety')).toBe('Shell Command Execution and Safety');
    expect(cleanTitle('Fix: composer return key')).toBe('Fix: composer return key');
    expect(cleanTitle('Requests per minute graph')).toBe('Requests per minute graph');
  });

  it('hands the original back when nothing meaningful is left', () => {
    expect(cleanTitle('Task:')).toBe('Task:');
    expect(cleanTitle('')).toBe('');
  });
});
