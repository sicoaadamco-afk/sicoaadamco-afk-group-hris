import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { DB } from '../../db/db.module';
import type { Db, Tx } from '../../db/client';
import { notificationPreferences, notifications, roles, userRoles, users } from '../../db/tables';

export interface NotificationInput {
  type: string;
  title: string;
  body?: string;
  link?: string;
  /** Same user + key is delivered once (used for daily reminders). */
  dedupeKey?: string;
}

export const NOTIFICATION_TYPES: Record<string, string> = {
  'approval.pending': 'Approvals waiting for me',
  'approval.decided': 'Decisions on my requests',
  'reminder.contract': 'Contract expirations',
  'reminder.probation': 'Probation evaluation deadlines',
  'reminder.document': 'Expiring 201 documents',
  'reminder.retirement': 'Upcoming retirement eligibility',
  'reminder.payroll': 'Payroll deadlines',
  'reminder.evaluation': 'Performance evaluation deadlines',
  'reminder.training': 'Training schedules',
  'reminder.interview': 'Upcoming interviews',
  'recruitment.applicant': 'New applicants',
  'attendance.discrepancy': 'Attendance discrepancies',
  'separation.clearance': 'Separation clearance tasks',
  'onboarding.task': 'Onboarding tasks',
};

@Injectable()
export class NotificationsService {
  private readonly log = new Logger('Notifications');
  constructor(@Inject(DB) private readonly db: Db) {}

  /** Writes in-app notifications (and queues emails) honoring each user's preferences. */
  async notify(userIds: string[], n: NotificationInput, tx: Tx = this.db) {
    const ids = [...new Set(userIds.filter(Boolean))];
    if (!ids.length) return;
    const prefs = await tx
      .select()
      .from(notificationPreferences)
      .where(and(inArray(notificationPreferences.userId, ids), eq(notificationPreferences.type, n.type)));
    const rows = ids
      .map((userId) => {
        const p = prefs.find((x) => x.userId === userId);
        const inApp = p?.inApp ?? true;
        const email = p?.email ?? true;
        if (!inApp && !email) return null;
        return {
          userId,
          type: n.type,
          title: n.title,
          body: n.body ?? null,
          link: n.link ?? null,
          dedupeKey: n.dedupeKey ?? null,
          emailPending: email,
          readAt: inApp ? null : new Date(),
        };
      })
      .filter((r): r is NonNullable<typeof r> => r !== null);
    if (rows.length) await tx.insert(notifications).values(rows).onConflictDoNothing();
  }

  /** Active users who hold any of the roles with a scope that covers the company/department. */
  async roleHolders(roleCodes: string[], companyId: string | null, departmentId?: string | null, tx: Tx = this.db) {
    const rows = await tx
      .select({ userId: userRoles.userId, scope: userRoles.scope, companyId: userRoles.companyId, departmentId: userRoles.departmentId })
      .from(userRoles)
      .innerJoin(roles, eq(roles.id, userRoles.roleId))
      .innerJoin(users, eq(users.id, userRoles.userId))
      .where(and(inArray(roles.code, roleCodes), eq(users.isActive, true)));
    return [
      ...new Set(
        rows
          .filter(
            (r) =>
              r.scope === 'GROUP' ||
              (r.scope === 'COMPANY' && companyId && r.companyId === companyId) ||
              (r.scope === 'DEPARTMENT' && departmentId && r.departmentId === departmentId),
          )
          .map((r) => r.userId),
      ),
    ];
  }

  list(userId: string, unreadOnly: boolean, limit = 50) {
    return this.db
      .select()
      .from(notifications)
      .where(and(eq(notifications.userId, userId), unreadOnly ? isNull(notifications.readAt) : undefined))
      .orderBy(desc(notifications.createdAt))
      .limit(limit);
  }

  async unreadCount(userId: string) {
    const [r] = await this.db
      .select({ n: sql<number>`count(*)::int` })
      .from(notifications)
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt)));
    return r.n;
  }

  async markRead(userId: string, id?: string) {
    await this.db
      .update(notifications)
      .set({ readAt: new Date() })
      .where(and(eq(notifications.userId, userId), isNull(notifications.readAt), id ? eq(notifications.id, id) : undefined));
  }

  async preferences(userId: string) {
    const prefs = await this.db.select().from(notificationPreferences).where(eq(notificationPreferences.userId, userId));
    return Object.entries(NOTIFICATION_TYPES).map(([type, label]) => {
      const p = prefs.find((x) => x.type === type);
      return { type, label, inApp: p?.inApp ?? true, email: p?.email ?? true };
    });
  }

  async setPreferences(userId: string, list: { type: string; inApp: boolean; email: boolean }[]) {
    for (const p of list) {
      if (!NOTIFICATION_TYPES[p.type]) continue;
      await this.db
        .insert(notificationPreferences)
        .values({ userId, type: p.type, inApp: !!p.inApp, email: !!p.email })
        .onConflictDoUpdate({ target: [notificationPreferences.userId, notificationPreferences.type], set: { inApp: !!p.inApp, email: !!p.email } });
    }
    return this.preferences(userId);
  }

  /** Sends queued emails. Without SMTP settings, emails are skipped and only in-app delivery happens. */
  async flushEmails(send: (to: string, subject: string, text: string) => Promise<void>) {
    const pending = await this.db
      .select({ id: notifications.id, title: notifications.title, body: notifications.body, link: notifications.link, email: users.email })
      .from(notifications)
      .innerJoin(users, eq(users.id, notifications.userId))
      .where(and(eq(notifications.emailPending, true), isNull(notifications.emailedAt), eq(users.isActive, true)))
      .limit(100);
    for (const p of pending) {
      try {
        const base = process.env.PUBLIC_URL ?? '';
        await send(p.email, `[HRIS] ${p.title}`, `${p.body ?? ''}${p.link ? `\n\n${base}${p.link}` : ''}\n\nGroup HRIS. Manage email preferences under Notifications.`);
        await this.db.update(notifications).set({ emailedAt: new Date(), emailPending: false }).where(eq(notifications.id, p.id));
      } catch (e) {
        this.log.warn(`Email to ${p.email} failed: ${(e as Error).message}`);
      }
    }
    return pending.length;
  }
}
