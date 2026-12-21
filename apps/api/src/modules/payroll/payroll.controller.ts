import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, StreamableFile } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { LoansBenefitsService } from './loans-benefits.service';
import * as D from './payroll.dto';
import { PayrollService } from './payroll.service';

const actorOf = (user: AuthUser, req: Request) => ({ user, ...clientInfo(req) });
const money = (v?: number | null) => (v == null ? null : String(v));

@Controller('payroll')
export class PayrollController {
  constructor(private readonly p: PayrollService) {}

  @Get('statutory-tables') @RequirePermissions('payroll.read')
  tables() { return this.p.listTables(); }
  @Post('statutory-tables') @RequirePermissions('payroll.settings')
  addTable(@Body() dto: D.StatutoryTableDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.addTable(dto, actorOf(u, r)); }

  @Get('components') @RequirePermissions('payroll.read')
  components() { return this.p.listComponents(); }
  @Post('components') @RequirePermissions('payroll.settings')
  createComponent(@Body() dto: D.ComponentDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.saveComponent(null, dto, actorOf(u, r)); }
  @Put('components/:id') @RequirePermissions('payroll.settings')
  updateComponent(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.ComponentDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.saveComponent(id, dto, actorOf(u, r)); }

  @Get('recurring') @RequirePermissions('payroll.read')
  recurring(@CurrentUser() u: AuthUser, @Query('employeeId', ParseUUIDPipe) employeeId: string) { return this.p.listRecurring(u, employeeId); }
  @Post('recurring') @RequirePermissions('payroll.manage')
  addRecurring(@Body() dto: D.RecurringDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.saveRecurring(null, dto, actorOf(u, r)); }
  @Put('recurring/:id') @RequirePermissions('payroll.manage')
  updateRecurring(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RecurringDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.saveRecurring(id, dto, actorOf(u, r)); }

  @Get('compensation') @RequirePermissions()
  compensation(@CurrentUser() u: AuthUser, @Query('employeeId', ParseUUIDPipe) employeeId: string) { return this.p.compensationHistory(u, employeeId); }
  @Post('compensation') @RequirePermissions('compensation.manage')
  setCompensation(@Body() dto: D.CompensationDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.setCompensation(dto, actorOf(u, r)); }

  @Get('runs') @RequirePermissions('payroll.read')
  runs(@CurrentUser() u: AuthUser, @Query() q: { companyId?: string; year?: string; status?: string }) { return this.p.listRuns(u, q); }
  @Post('runs') @RequirePermissions('payroll.manage')
  createRun(@Body() dto: D.RunDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.createRun(dto, actorOf(u, r)); }
  @Get('runs/:id') @RequirePermissions('payroll.read')
  run(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.p.runDetail(u, id); }
  @Post('runs/:id/compute') @HttpCode(200) @RequirePermissions('payroll.manage')
  compute(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.compute(u, id, actorOf(u, r)); }
  @Post('runs/:id/submit') @HttpCode(200) @RequirePermissions('payroll.manage')
  submit(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.submit(u, id, actorOf(u, r)); }
  @Post('runs/:id/release') @HttpCode(200) @RequirePermissions('payroll.manage')
  release(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.release(u, id, actorOf(u, r)); }
  @Post('runs/:id/cancel') @HttpCode(200) @RequirePermissions('payroll.manage')
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.cancelRun(u, id, actorOf(u, r)); }
  @Post('runs/:id/adjustments') @RequirePermissions('payroll.manage')
  adjust(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.AdjustmentDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.addAdjustment(u, id, dto, actorOf(u, r)); }
  @Delete('runs/:id/adjustments/:adjId') @RequirePermissions('payroll.manage')
  removeAdjustment(@Param('id', ParseUUIDPipe) id: string, @Param('adjId', ParseUUIDPipe) adjId: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.removeAdjustment(u, id, adjId, actorOf(u, r)); }
  @Get('runs/:id/reconciliation') @RequirePermissions('payroll.read')
  reconcile(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.p.reconcile(u, id); }
  @Get('runs/:id/register.xlsx') @RequirePermissions('payroll.read', 'report.export')
  async register(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request, @Res({ passthrough: true }) res: Response) {
    const f = await this.p.registerXlsx(u, id, actorOf(u, r));
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
    return new StreamableFile(f.buffer);
  }
  @Get('runs/:id/bank-file.csv') @RequirePermissions('payroll.manage')
  async bank(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request, @Res({ passthrough: true }) res: Response) {
    const f = await this.p.bankFile(u, id, actorOf(u, r));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${f.fileName}"`);
    return f.csv;
  }
  @Get('remittance') @RequirePermissions('payroll.read')
  remittance(@CurrentUser() u: AuthUser, @Query() q: { companyId: string; month: string }) { return this.p.remittance(u, q); }

  @Get('payslips/mine') @RequirePermissions()
  mine(@CurrentUser() u: AuthUser) { return this.p.myPayslips(u); }
  @Get('payslips/:id') @RequirePermissions()
  payslip(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.p.payslip(u, id, actorOf(u, r)); }
}

@Controller()
export class LoansBenefitsController {
  constructor(private readonly s: LoansBenefitsService) {}

  @Get('loans') @RequirePermissions()
  loans(@CurrentUser() u: AuthUser, @Query() q: { employeeId?: string; status?: string; mine?: string }) { return this.s.listLoans(u, q); }
  @Post('loans') @RequirePermissions()
  createLoan(@Body() dto: D.LoanDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.s.createLoan(u, dto, actorOf(u, r)); }
  @Get('loans/:id') @RequirePermissions()
  loan(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.s.loanDetail(u, id); }
  @Post('loans/:id/actions') @HttpCode(200) @RequirePermissions('loan.manage')
  loanAction(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.LoanActionDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.s.loanAction(u, id, dto, actorOf(u, r)); }

  @Get('benefits/plans') @RequirePermissions()
  plans() { return this.s.listPlans(); }
  @Post('benefits/plans') @RequirePermissions('benefit.manage')
  createPlan(@Body() dto: D.PlanDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.s.savePlan(null, { ...dto, employerCost: money(dto.employerCost), employeeShare: money(dto.employeeShare), dependentCost: money(dto.dependentCost) }, actorOf(u, r)); }
  @Put('benefits/plans/:id') @RequirePermissions('benefit.manage')
  updatePlan(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.PlanDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.s.savePlan(id, { ...dto, employerCost: money(dto.employerCost), employeeShare: money(dto.employeeShare), dependentCost: money(dto.dependentCost) }, actorOf(u, r)); }
  @Get('benefits/enrollments') @RequirePermissions()
  enrollments(@CurrentUser() u: AuthUser, @Query() q: { employeeId?: string; planId?: string }) {
    if (!u.grants.some((g) => g.permissions.has('benefit.manage'))) q.employeeId = u.employeeId ?? '00000000-0000-0000-0000-000000000000';
    return this.s.enrollments(u, q);
  }
  @Post('benefits/enrollments') @RequirePermissions('benefit.manage')
  enroll(@Body() dto: D.EnrollDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.s.enroll(dto, actorOf(u, r)); }
  @Post('benefits/enrollments/:id/end') @HttpCode(200) @RequirePermissions('benefit.manage')
  end(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.EndDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.s.endEnrollment(id, dto.endDate, actorOf(u, r)); }
}
