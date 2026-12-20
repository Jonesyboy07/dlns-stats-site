import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../../localisation/en/navigation.json', () => ({
  default: {
    nightShift: 'Custom night shift',
    thisWeek: 'Custom week',
    matches: 'Custom matches',
    teams: 'Custom teams',
    community: 'Custom community',
  },
}));

import { NAV } from './navConfig';

describe('navigation text', () => {
  it('uses the catalog for both menu labels and their links', () => {
    expect(NAV[0].label).toBe('Custom night shift');
    expect(NAV[0].columns[0].items[0]).toEqual({
      label: 'Custom week',
      to: '/week',
    });
    expect(NAV[1].columns[0].items[1].label).toBe('Custom teams');
    expect(NAV[3].label).toBe('Custom community');
  });
});
