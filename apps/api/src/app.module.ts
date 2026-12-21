import { Controller, Get, Inject, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { JwtModule } from '@nestjs/jwt';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { sql } from 'drizzle-orm';
import { env } from './config/env';
import { CommonModule } from './common/common.module';
import { Public } from './common/decorators';
import { AuthGuard } from './common/guards/auth.guard';
import { PermissionsGuard } from './common/guards/permissions.guard';
import { DB, DbModule } from './db/db.module';
import type { Db } from './db/client';
import { AuthModule } from './modules/auth/auth.module';
import { DashboardModule } from './modules/dashboard/dashboard.module';
import { EmployeesModule } from './modules/employees/employees.module';
import { OrgModule } from './modules/org/org.module';
import { PositionsModule } from './modules/positions/positions.module';
import { SecurityModule } from './modules/security/security.module';
import { WorkflowModule } from './modules/workflow/workflow.module';
import { RecruitmentModule } from './modules/recruitment/recruitment.module';
import { TimeModule } from './modules/time/time.module';
import { PayrollModule } from './modules/payroll/payroll.module';

@Controller('health')
class HealthController {
  constructor(@Inject(DB) private readonly db: Db) {}

  @Public()
  @Get()
  async health() {
    await this.db.execute(sql`select 1`);
    return { status: 'ok', version: process.env.npm_package_version ?? '0.2.0' };
  }
}

@Module({
  imports: [
    DbModule,
    CommonModule,
    JwtModule.register({ global: true, secret: env().jwtSecret, signOptions: { issuer: 'group-hris', algorithm: 'HS256' }, verifyOptions: { issuer: 'group-hris', algorithms: ['HS256'] } }),
    ThrottlerModule.forRoot([{ ttl: 60_000, limit: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 300) }]),
    WorkflowModule,
    AuthModule,
    OrgModule,
    PositionsModule,
    EmployeesModule,
    DashboardModule,
    SecurityModule,
    RecruitmentModule,
    TimeModule,
    PayrollModule,
  ],
  controllers: [HealthController],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: PermissionsGuard },
  ],
})
export class AppModule {}
