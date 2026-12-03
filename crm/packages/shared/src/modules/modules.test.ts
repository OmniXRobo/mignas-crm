import { describe, expect, it } from 'vitest';
import type { Grant } from '../rbac/roles.js';
import { grantsWithoutModules, isModuleKey, moduleFlagKey } from './index.js';

const grants: Grant[] = [
  { key: 'conversation.read', scope: 'all' },
  { key: 'product.read', scope: 'all' },
  { key: 'license.issue', scope: 'all' },
  { key: 'payment.verify', scope: 'all', approval: true },
  { key: 'trading_account.manage', scope: 'own' },
  { key: 'user.read', scope: 'all' },
];

describe('modules', () => {
  it('keeps every grant when no module is off', () => {
    expect(grantsWithoutModules(grants, [])).toEqual(grants);
  });

  it('drops the EA store permissions when the store is off, and keeps the rest', () => {
    expect(grantsWithoutModules(grants, ['ea_store']).map((g) => g.key)).toEqual([
      'conversation.read',
      'user.read',
    ]);
  });

  it('names flags module.<key> and knows its keys', () => {
    expect(moduleFlagKey('ea_store')).toBe('module.ea_store');
    expect(isModuleKey('ea_store')).toBe(true);
    expect(isModuleKey('toString')).toBe(false);
  });
});
