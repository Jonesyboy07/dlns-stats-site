import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../localisation/en/content.json', () => ({
  default: {
    message: '{{value1}} wins against {{value2}}',
    literal: 'Example {{value1}}',
  },
}));

import { siteText } from './siteText';

describe('siteText', () => {
  it('inserts dynamic values in catalog text', () => {
    expect(siteText('content.message', { value1: 'A', value2: 'B' })).toBe('A wins against B');
    expect(() => siteText('content.message', { value1: 'A' })).toThrow('Missing site text value');
  });

  it('leaves literal placeholders alone when no values are supplied', () => {
    expect(siteText('content.literal')).toBe('Example {{value1}}');
  });
});
