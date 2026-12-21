import { BadRequestException } from '@nestjs/common';

export const PASSWORD_HISTORY_DEPTH = 5;

/** Company password policy. Returns a list of unmet rules (empty = OK). */
export function passwordProblems(password: string, email?: string): string[] {
  const problems: string[] = [];
  if (password.length < 12) problems.push('at least 12 characters');
  if (password.length > 128) problems.push('at most 128 characters');
  if (!/[a-z]/.test(password)) problems.push('a lowercase letter');
  if (!/[A-Z]/.test(password)) problems.push('an uppercase letter');
  if (!/\d/.test(password)) problems.push('a number');
  if (!/[^A-Za-z0-9]/.test(password)) problems.push('a symbol');
  const local = email?.split('@')[0]?.toLowerCase();
  if (local && local.length >= 3 && password.toLowerCase().includes(local)) problems.push('not contain your email name');
  return problems;
}

export function assertPasswordPolicy(password: string, email?: string) {
  const p = passwordProblems(password, email);
  if (p.length) throw new BadRequestException(`Password must have ${p.join(', ')}`);
}
