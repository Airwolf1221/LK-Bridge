import type { Account } from './types.js';
import { max, min, requireRule } from './values.js';

export function spend(account: Account, price: bigint) {
  requireRule(price >= 0n && account.bank + account.balance >= price, 'insufficient XP');
  const reserved = min(account.bank, price);
  account.bank -= reserved;
  account.balance -= price - reserved;
}
export function reserve(account: Account, eligible: bigint, limit: bigint) {
  requireRule(eligible >= 0n && limit >= 0n, 'invalid reserve');
  const retained = min(eligible, max(0n, limit - account.bank));
  account.bank += retained;
  account.discarded += eligible - retained;
}
