import { Inject, Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { and, eq, gte, inArray, isNotNull, isNull, lte, sql } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import { DB } from '../../db/db.module';
import type { Db } from '../../db/client';
import { employeeDocuments, employeePersonal, employees } from '../../db/tables';
import { RulesService } from '../../common/rules.service';
import { daysFromToday, today } from '../../common/util';
import { NotificationsService } from './notifications.service';

type Job = { name: string; everyMinutes: number; run: () => Promise<unknown> };

/**
 * Background jobs: the email outbox and daily HR reminders. Reminders use a
 * dedupe key per day, so running on several servers or restarting is safe.
 * Set ENABLE_SCHEDULER=false on extra API instances to avoid duplicate work.
 */
@Injectable()
export class SchedulerService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly log = new Logger('Scheduler');
  private timers: NodeJS.Timeout[] = [];
  private jobs: Job[] = [];
  private transport = process.env.SMTP_HOST
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT ?? 587),
        secure: process.env.SMTP_SECURE === 'true',
        auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD } : undefined,
      })
    : null;

  constructor(
    @Inject(DB) private readonly db: Db,
    private readonly notifications: NotificationsService,
    private readonly rules: RulesService,
  ) {
    this.add('email-outbox', 1, () => this.flushEmails());
    this.add('hr-reminders', 60, () => this.reminders());
  }

  /** Other modules add their own reminder jobs here. */
  add(name: string, everyMinutes: number, run: () => Promise<unknown>) {
    this.jobs.push({ name, everyMinutes, run });
  }

  onApplicationBootstrap() {
    if (process.env.ENABLE_SCHEDULER === 'false' || process.env.NODE_ENV === 'test') return;
    for (const j of this.jobs) {
      const tick = () => j.run().catch((e) => this.log.warn(`${j.name}: ${(e as Error).message}`));
      setTimeout(tick, 15_000);
      this.timers.push(setInterval(tick, j.everyMinutes * 60_000));
    }
  }

  onApplicationShutdown() {
    this.timers.forEach(clearInterval);
  }

  private async flushEmails() {
    if (!this.transport) return 0;
    const from = process.env.SMTP_FROM ?? 'hris@localhost';
    return this.notifications.flushEmails(async (to, subject, text) => {
      await this.transport!.sendMail({ from, to, subject, text });
    });
  }

  /** Contract, probation and document-expiry reminders to HR for each company. */
  async reminders() {
    const t = today();
    const active = await this.rules.activeStatuses();
    const contractCls = await this.rules.contractClassifications();
    const probation = await this.rules.probationRules();
    const hr = (companyId: string) => this.notifications.roleHolders(['HR_MANAGER', 'HR_OFFICER', 'GROUP_HR_ADMIN'], companyId);
    const name = (r: { first: string; last: string }) => `${r.last}, ${r.first}`;

    const contracts = await this.db
      .select({ id: employees.id, companyId: employees.companyId, end: employees.contractEndDate, first: employeePersonal.firstName, last: employeePersonal.lastName })
      .from(employees)
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .where(and(inArray(employees.status, active), inArray(employees.classification, contractCls), isNotNull(employees.contractEndDate), gte(employees.contractEndDate, t), lte(employees.contractEndDate, daysFromToday(30)), isNull(employees.archivedAt)));
    for (const c of contracts) {
      await this.notifications.notify(await hr(c.companyId), { type: 'reminder.contract', title: `Contract ending ${c.end}: ${name(c)}`, body: 'Decide on renewal or end of contract.', link: `/employees/${c.id}`, dedupeKey: `contract:${c.id}:${c.end}` });
    }
    for (const p of probation) {
      const rows = await this.db
        .select({ id: employees.id, companyId: employees.companyId, hired: employees.dateHired, first: employeePersonal.firstName, last: employeePersonal.lastName })
        .from(employees)
        .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
        .where(
          and(
            eq(employees.classification, p.code),
            isNull(employees.regularizationDate),
            inArray(employees.status, active),
            sql`(${employees.dateHired} + make_interval(months => ${p.months}))::date between ${t}::date and ${daysFromToday(30)}::date`,
          ),
        );
      for (const r of rows) {
        await this.notifications.notify(await hr(r.companyId), { type: 'reminder.probation', title: `Probation evaluation due: ${name(r)}`, body: `Hired ${r.hired}. Evaluate before the probation period ends.`, link: `/employees/${r.id}`, dedupeKey: `probation:${r.id}` });
      }
    }
    const docs = await this.db
      .select({ employeeId: employeeDocuments.employeeId, expires: employeeDocuments.expiresAt, companyId: employees.companyId, first: employeePersonal.firstName, last: employeePersonal.lastName })
      .from(employeeDocuments)
      .innerJoin(employees, eq(employees.id, employeeDocuments.employeeId))
      .innerJoin(employeePersonal, eq(employeePersonal.employeeId, employees.id))
      .where(and(isNull(employeeDocuments.supersededAt), gte(employeeDocuments.expiresAt, t), lte(employeeDocuments.expiresAt, daysFromToday(30)), inArray(employees.status, active)));
    for (const d of docs) {
      await this.notifications.notify(await hr(d.companyId), { type: 'reminder.document', title: `201 document expiring ${d.expires}: ${name(d)}`, link: `/employees/${d.employeeId}`, dedupeKey: `doc:${d.employeeId}:${d.expires}` });
    }
    return contracts.length + docs.length;
  }
}
