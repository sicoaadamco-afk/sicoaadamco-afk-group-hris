/**
 * Pure payroll rules (no database). Every rate comes from statutory_tables so a change in
 * law is a data update. Amounts are pesos rounded to centavos.
 */
import type { PayLine } from '../../db/schema-payroll';

export const r2 = (v: number) => Math.round((v + Number.EPSILON) * 100) / 100;

// ───────── statutory tables (shapes stored in statutory_tables.data) ─────────
export interface SssTable {
  eeRate: number; // 0.05
  erRate: number; // 0.10
  minMsc: number; // 5000
  maxMsc: number; // 35000
  step: number; // 500
  /** Employees' Compensation, employer-paid. */
  ec: { belowMsc: number; low: number; high: number }; // MSC < 15000 → 10, else 30
}
export interface PhilHealthTable {
  rate: number; // 0.05 total, shared equally
  floor: number;
  ceiling: number;
}
export interface PagIbigTable {
  lowThreshold: number; // 1500
  eeLowRate: number; // 0.01
  eeRate: number; // 0.02
  erRate: number; // 0.02
  maxFundSalary: number; // 10000
}
/** Bracket rows sorted ascending: tax = base + rate × (income − over). */
export interface TaxTable {
  brackets: { over: number; base: number; rate: number }[];
}
export interface Premiums {
  overtime: number; // 1.25 on an ordinary day
  restDay: number; // 1.30
  specialHoliday: number; // 1.30
  specialHolidayRestDay: number; // 1.50
  regularHoliday: number; // 2.00
  regularHolidayRestDay: number; // 2.60
  overtimeOnPremiumDay: number; // 1.30 × the day rate
  nightDiff: number; // 0.10 of the hourly rate
}

/** Monthly salary credit for a month's compensation (₱500 steps; the bracket midpoint rounds up). */
export function sssMsc(t: SssTable, monthly: number) {
  if (monthly < t.minMsc + t.step / 2) return t.minMsc;
  const msc = Math.floor((monthly + t.step / 2) / t.step) * t.step;
  return Math.min(t.maxMsc, msc);
}

export function sss(t: SssTable, monthly: number) {
  const msc = sssMsc(t, monthly);
  return { msc, ee: r2(msc * t.eeRate), er: r2(msc * t.erRate), ec: msc < t.ec.belowMsc ? t.ec.low : t.ec.high };
}

export function philHealth(t: PhilHealthTable, monthlyBasic: number) {
  const base = Math.min(t.ceiling, Math.max(t.floor, monthlyBasic));
  const total = r2(base * t.rate);
  const ee = r2(total / 2);
  return { base, ee, er: r2(total - ee) };
}

export function pagIbig(t: PagIbigTable, monthly: number) {
  const base = Math.min(t.maxFundSalary, monthly);
  return { ee: r2(base * (monthly <= t.lowThreshold ? t.eeLowRate : t.eeRate)), er: r2(base * t.erRate) };
}

export function withholding(t: TaxTable, taxable: number) {
  if (taxable <= 0) return 0;
  const b = [...t.brackets].reverse().find((x) => taxable > x.over) ?? t.brackets[0];
  return r2(b.base + b.rate * (taxable - b.over));
}

// ───────── payslip ─────────
export interface CompInput {
  id: string;
  payBasis: 'MONTHLY' | 'DAILY';
  rate: number;
  workDaysPerYear: number;
  minimumWageEarner: boolean;
  taxExempt: boolean;
}
export interface DayRow {
  status: string;
  holidayKind: string | null;
  restDay: boolean;
  workedMinutes: number;
  lateMinutes: number;
  undertimeMinutes: number;
  overtimeMinutes: number;
  nightDiffMinutes: number;
  leaveDays: number;
  leavePaid: boolean;
}
export interface ItemInput {
  code: string;
  name: string;
  kind: 'EARNING' | 'DEDUCTION';
  amount: number;
  taxable: boolean;
  deMinimis: boolean;
  otherBenefit: boolean;
  partOfBasic: boolean;
  ref?: string;
}
export interface LoanInput {
  id: string;
  name: string;
  amortization: number;
  balance: number;
}
export interface Tables {
  sss: SssTable;
  philHealth: PhilHealthTable;
  pagIbig: PagIbigTable;
  tax: TaxTable;
  premiums: Premiums;
  otherBenefitsCeiling: number; // 90,000 a year
}
export interface PayslipInput {
  comp: CompInput;
  kind: 'REGULAR' | 'OFF_CYCLE' | 'THIRTEENTH_MONTH' | 'FINAL_PAY';
  /** Statutory deductions: SPLIT = half each cutoff; FIRST/SECOND = whole month on that cutoff; NONE. */
  statutory: 'SPLIT' | 'FIRST' | 'SECOND' | 'NONE';
  cutoff: 'FIRST' | 'SECOND' | null;
  /** Days of the attendance window; for monthly-paid, absences and tardiness are deducted. */
  days: DayRow[];
  /** Pay-period share of the monthly salary: 0.5 for semi-monthly. */
  periodFraction: number;
  items: ItemInput[];
  loans: LoanInput[];
  ytd: { otherBenefits: number; basic: number; thirteenthPaid: number };
  tables: Tables;
}
export interface PayslipResult {
  basicPay: number;
  grossPay: number;
  taxableIncome: number;
  withholdingTax: number;
  totalDeductions: number;
  netPay: number;
  employerCost: number;
  lines: PayLine[];
  attendance: Record<string, number>;
  warnings: string[];
  loanPayments: { loanId: string; amount: number }[];
}

export function rates(c: CompInput) {
  const daily = c.payBasis === 'DAILY' ? c.rate : (c.rate * 12) / c.workDaysPerYear;
  const monthly = c.payBasis === 'MONTHLY' ? c.rate : (c.rate * c.workDaysPerYear) / 12;
  return { daily, hourly: daily / 8, monthly };
}

export function computePayslip(i: PayslipInput): PayslipResult {
  const { daily, hourly, monthly } = rates(i.comp);
  const P = i.tables.premiums;
  const lines: PayLine[] = [];
  const warnings: string[] = [];
  const add = (l: PayLine) => {
    if (Math.abs(l.amount) >= 0.005) lines.push({ ...l, amount: r2(l.amount) });
  };
  const att = { absentDays: 0, unpaidLeaveDays: 0, paidLeaveDays: 0, lateMinutes: 0, undertimeMinutes: 0, overtimeMinutes: 0, nightDiffMinutes: 0, daysWorked: 0, incompleteDays: 0 };

  let basic = 0;
  let thirteenth = 0;
  if (i.kind === 'THIRTEENTH_MONTH') {
    // One-twelfth of basic salary earned in the year, less any advance already paid.
    thirteenth = r2(Math.max(0, i.ytd.basic / 12 - i.ytd.thirteenthPaid));
    add({ code: '13TH', name: '13th month pay', kind: 'EARNING', amount: thirteenth, taxable: false });
  } else {
    if (i.comp.payBasis === 'MONTHLY') basic = monthly * i.periodFraction;
    for (const d of i.days) {
      att.lateMinutes += d.lateMinutes;
      att.undertimeMinutes += d.undertimeMinutes;
      att.nightDiffMinutes += d.nightDiffMinutes;
      att.overtimeMinutes += d.overtimeMinutes;
      if (d.status === 'PRESENT' || d.status === 'OFFICIAL_BUSINESS') att.daysWorked++;
      if (d.status === 'INCOMPLETE') att.incompleteDays++;
      if (d.leaveDays > 0) {
        if (d.leavePaid) att.paidLeaveDays += d.leaveDays;
        else att.unpaidLeaveDays += d.leaveDays;
      }
      if (d.status === 'ABSENT') att.absentDays++;
      if (i.comp.payBasis === 'DAILY') {
        // Daily-paid: paid for days worked, paid leave and unworked regular holidays.
        if (!d.restDay && (d.status === 'PRESENT' || d.status === 'OFFICIAL_BUSINESS')) basic += daily * (d.leaveDays > 0 && !d.leavePaid ? 1 - d.leaveDays : 1);
        else if (d.status === 'LEAVE' && d.leavePaid) basic += daily * d.leaveDays;
        else if (d.status === 'HOLIDAY' && d.holidayKind === 'REGULAR') basic += daily;
      }
      // Premiums for work on rest days and holidays (the 100% base is in basic pay for ordinary days).
      const worked = d.status === 'PRESENT' ? d.workedMinutes / 60 : 0;
      const ot = d.overtimeMinutes / 60;
      const rh = d.holidayKind === 'REGULAR';
      const sh = d.holidayKind === 'SPECIAL_NON_WORKING' || d.holidayKind === 'LOCAL';
      const dayRate = rh ? (d.restDay ? P.regularHolidayRestDay : P.regularHoliday) : sh ? (d.restDay ? P.specialHolidayRestDay : P.specialHoliday) : d.restDay ? P.restDay : 1;
      if (d.restDay) {
        // Rest-day hours count only when approved (the engine stores them as overtime): first 8 at the day rate, the rest at the OT rate.
        const first = Math.min(8, ot);
        const after = Math.max(0, ot - 8);
        if (first) add({ code: rh ? 'RH_RD' : sh ? 'SH_RD' : 'RD', name: rh ? 'Regular holiday on rest day' : sh ? 'Special day on rest day' : 'Rest day work', kind: 'EARNING', amount: first * hourly * dayRate, qty: r2(first) });
        if (after) add({ code: 'OT_PREM', name: 'Overtime on rest day or holiday', kind: 'EARNING', amount: after * hourly * dayRate * P.overtimeOnPremiumDay, qty: r2(after) });
      } else if (rh || sh) {
        if (worked) add({ code: rh ? 'RH' : 'SH', name: rh ? 'Regular holiday premium' : 'Special day premium', kind: 'EARNING', amount: worked * hourly * (dayRate - 1), qty: r2(worked) });
        const extra = Math.max(0, ot - worked);
        if (extra) add({ code: 'OT_PREM', name: 'Overtime on rest day or holiday', kind: 'EARNING', amount: extra * hourly * dayRate * P.overtimeOnPremiumDay, qty: r2(extra) });
      } else if (ot) add({ code: 'OT', name: 'Overtime', kind: 'EARNING', amount: ot * hourly * P.overtime, qty: r2(ot) });
    }
    if (i.comp.payBasis === 'MONTHLY') {
      const absence = (att.absentDays + att.unpaidLeaveDays) * daily;
      const tardy = ((att.lateMinutes + att.undertimeMinutes) / 60) * hourly;
      if (absence) add({ code: 'ABSENT', name: 'Absences and unpaid leave', kind: 'EARNING', amount: -absence, qty: att.absentDays + att.unpaidLeaveDays });
      if (tardy) add({ code: 'TARDY', name: 'Late and undertime', kind: 'EARNING', amount: -tardy, qty: r2((att.lateMinutes + att.undertimeMinutes) / 60) });
      basic = Math.max(0, basic - absence - tardy);
      if (att.incompleteDays) warnings.push(`${att.incompleteDays} day(s) with a missing time in or out were paid in full; correct them before validating the period.`);
    }
    if (att.nightDiffMinutes) add({ code: 'ND', name: 'Night differential', kind: 'EARNING', amount: (att.nightDiffMinutes / 60) * hourly * P.nightDiff, qty: r2(att.nightDiffMinutes / 60) });
  }
  const basicLine = i.comp.payBasis === 'MONTHLY' ? monthly * i.periodFraction : basic;
  if (i.kind !== 'THIRTEENTH_MONTH') lines.unshift({ code: 'BASIC', name: i.comp.payBasis === 'MONTHLY' ? 'Basic salary' : 'Basic pay (days paid)', kind: 'EARNING', amount: r2(basicLine), taxable: true });

  // Allowances, adjustments, other benefits.
  let otherBenefits = thirteenth;
  for (const it of i.items.filter((x) => x.kind === 'EARNING')) {
    add({ code: it.code, name: it.name, kind: 'EARNING', amount: it.amount, taxable: it.taxable && !it.deMinimis && !it.otherBenefit, ref: it.ref });
    if (it.otherBenefit) otherBenefits += it.amount;
  }
  // 13th month and other benefits are tax-free up to the yearly ceiling; the excess is taxable.
  const ceilingLeft = Math.max(0, i.tables.otherBenefitsCeiling - i.ytd.otherBenefits);
  const excessBenefits = r2(Math.max(0, otherBenefits - ceilingLeft));
  if (excessBenefits > 0) warnings.push(`₱${excessBenefits.toFixed(2)} of 13th month and other benefits is over the yearly tax-free ceiling and is taxed.`);

  const earnings = lines.filter((l) => l.kind === 'EARNING');
  const gross = r2(earnings.reduce((s, l) => s + l.amount, 0));
  const taxableEarnings = r2(earnings.filter((l) => l.taxable !== false && l.code !== '13TH').reduce((s, l) => s + l.amount, 0) + excessBenefits);

  // Statutory contributions, computed on the month and deducted per the company schedule.
  let eeStat = 0;
  let erCost = 0;
  const share = i.kind !== 'REGULAR' ? 0 : i.statutory === 'NONE' ? 0 : i.statutory === 'SPLIT' ? 0.5 : i.cutoff === i.statutory ? 1 : 0;
  if (share > 0) {
    const s = sss(i.tables.sss, monthly);
    const ph = philHealth(i.tables.philHealth, monthly);
    const pi = pagIbig(i.tables.pagIbig, monthly);
    const parts: [string, string, number, number][] = [
      ['SSS', 'SSS contribution', s.ee, s.er + s.ec],
      ['PHIC', 'PhilHealth contribution', ph.ee, ph.er],
      ['HDMF', 'Pag-IBIG contribution', pi.ee, pi.er],
    ];
    for (const [code, name, ee, er] of parts) {
      add({ code, name, kind: 'DEDUCTION', amount: ee * share });
      add({ code: `${code}_ER`, name: `${name} (employer)`, kind: 'EMPLOYER', amount: er * share });
      eeStat += r2(ee * share);
      erCost += r2(er * share);
    }
  }
  const taxable = r2(Math.max(0, taxableEarnings - eeStat));
  const tax = i.comp.minimumWageEarner || i.comp.taxExempt ? 0 : withholding(i.tables.tax, i.kind === 'THIRTEENTH_MONTH' ? excessBenefits : taxable);
  if (tax) add({ code: 'WTAX', name: 'Withholding tax', kind: 'DEDUCTION', amount: tax });

  // Other deductions, then loans, skipped (and flagged) rather than paying negative net pay.
  let net = r2(gross - eeStat - tax);
  if (net < 0) warnings.push('Statutory deductions and tax exceed gross pay.');
  for (const it of i.items.filter((x) => x.kind === 'DEDUCTION')) {
    if (net - it.amount < 0) {
      warnings.push(`${it.name} (₱${it.amount.toFixed(2)}) was not deducted: not enough net pay.`);
      continue;
    }
    add({ code: it.code, name: it.name, kind: 'DEDUCTION', amount: it.amount, ref: it.ref });
    net = r2(net - it.amount);
  }
  const loanPayments: { loanId: string; amount: number }[] = [];
  if (i.kind === 'REGULAR' || i.kind === 'FINAL_PAY') {
    for (const l of i.loans) {
      const due = r2(Math.min(l.balance, i.kind === 'FINAL_PAY' ? l.balance : l.amortization));
      if (due <= 0) continue;
      const pay = r2(Math.min(due, Math.max(0, net)));
      if (pay < due) warnings.push(`${l.name}: ₱${pay.toFixed(2)} of ₱${due.toFixed(2)} deducted (not enough net pay).`);
      if (pay <= 0) continue;
      add({ code: 'LOAN', name: l.name, kind: 'DEDUCTION', amount: pay, ref: l.id });
      loanPayments.push({ loanId: l.id, amount: pay });
      net = r2(net - pay);
    }
  }
  const deductions = r2(lines.filter((l) => l.kind === 'DEDUCTION').reduce((s, l) => s + l.amount, 0));
  const employer = r2(lines.filter((l) => l.kind === 'EMPLOYER').reduce((s, l) => s + l.amount, 0));
  return {
    basicPay: r2(i.kind === 'THIRTEENTH_MONTH' ? 0 : basic),
    grossPay: gross,
    taxableIncome: i.kind === 'THIRTEENTH_MONTH' ? excessBenefits : taxable,
    withholdingTax: tax,
    totalDeductions: deductions,
    netPay: r2(gross - deductions),
    employerCost: r2(gross + employer),
    lines,
    attendance: att,
    warnings,
    loanPayments,
  };
}
