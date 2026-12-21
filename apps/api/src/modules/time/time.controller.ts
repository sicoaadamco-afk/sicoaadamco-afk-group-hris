import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { env } from '../../config/env';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { today } from '../../common/util';
import { AttendanceService } from './attendance.service';
import { LeaveService } from './leave.service';
import * as D from './time.dto';

const actorOf = (user: AuthUser, req: Request) => ({ user, ...clientInfo(req) });
const upload = (mb: number) => FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: mb * 1024 * 1024, files: 1 } });

@Controller('attendance')
export class AttendanceController {
  constructor(private readonly a: AttendanceService) {}

  @Get('schedules') @RequirePermissions('attendance.read')
  schedules() { return this.a.listSchedules(); }
  @Post('schedules') @RequirePermissions('attendance.manage')
  createSchedule(@Body() dto: D.ScheduleDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.saveSchedule(null, { ...dto, requiredHours: dto.requiredHours != null ? String(dto.requiredHours) : null }, actorOf(u, req)); }
  @Put('schedules/:id') @RequirePermissions('attendance.manage')
  updateSchedule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.ScheduleDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.saveSchedule(id, { ...dto, requiredHours: dto.requiredHours != null ? String(dto.requiredHours) : null }, actorOf(u, req)); }
  @Post('schedules/assign') @HttpCode(200) @RequirePermissions('attendance.manage')
  assign(@Body() dto: D.AssignScheduleDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.assignSchedule(dto, actorOf(u, req)); }

  @Get('holidays') @RequirePermissions()
  holidays(@Query('year') year?: string) { return this.a.listHolidays(Number(year ?? today().slice(0, 4))); }
  @Post('holidays') @RequirePermissions('attendance.manage')
  createHoliday(@Body() dto: D.HolidayDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.saveHoliday(null, dto, actorOf(u, req)); }
  @Put('holidays/:id') @RequirePermissions('attendance.manage')
  updateHoliday(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.HolidayDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.saveHoliday(id, dto, actorOf(u, req)); }
  @Delete('holidays/:id') @RequirePermissions('attendance.manage')
  deleteHoliday(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.deleteHoliday(id, actorOf(u, req)); }

  /** CSV columns: employee number, date-time (YYYY-MM-DD HH:mm local or ISO), IN/OUT, optional device. */
  @Post('import') @RequirePermissions('attendance.manage') @UseInterceptors(upload(20))
  import(@UploadedFile() file: Express.Multer.File, @CurrentUser() u: AuthUser, @Req() req: Request) {
    if (!file) throw new BadRequestException('Attach the CSV file exported from the biometric device');
    return this.a.ingest(this.a.parseCsv(file.buffer.toString('utf8')), 'IMPORT', file.originalname, actorOf(u, req));
  }
  /** JSON push from a device gateway or integration service. */
  @Post('punches') @RequirePermissions('attendance.manage')
  punches(@Body() dto: D.PunchBatchDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.ingest(dto.rows, 'API', dto.source ?? 'api', actorOf(u, req)); }

  @Post('recompute') @HttpCode(200) @RequirePermissions('attendance.manage')
  recompute(@Body() dto: D.RecomputeDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.recompute(dto, actorOf(u, req)); }
  @Post('validate') @HttpCode(200) @RequirePermissions('attendance.manage')
  validate(@Body() dto: D.ValidatePeriodDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.validate(dto, actorOf(u, req)); }

  /** Own records for anyone; others need attendance.read within scope. */
  @Get('days') @RequirePermissions()
  days(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    if (!u.grants.some((g) => g.permissions.has('attendance.read'))) q.employeeId = u.employeeId ?? '00000000-0000-0000-0000-000000000000';
    return this.a.days(u, q);
  }
  @Get('summary') @RequirePermissions('attendance.read')
  summary(@CurrentUser() u: AuthUser, @Query() q: { from: string; to: string; companyId?: string; departmentId?: string }) { return this.a.summary(u, q); }

  @Get('requests') @RequirePermissions()
  requests(@CurrentUser() u: AuthUser, @Query() q: { mine?: string; status?: string }) { return this.a.listRequests(u, q); }
  @Post('requests') @RequirePermissions()
  createRequest(@Body() dto: D.AttendanceRequestDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.createRequest(u, dto, actorOf(u, req)); }
}

@Controller('leave')
export class LeaveController {
  constructor(private readonly l: LeaveService) {}

  @Get('types') @RequirePermissions()
  types(@Query('all') all?: string) { return this.l.listTypes(all === 'true'); }
  @Post('types') @RequirePermissions('leave.manage')
  createType(@Body() dto: D.LeaveTypeDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.l.saveType(null, this.typeValues(dto), actorOf(u, req)); }
  @Put('types/:id') @RequirePermissions('leave.manage')
  updateType(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.LeaveTypeDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.l.saveType(id, this.typeValues(dto), actorOf(u, req)); }
  private typeValues(dto: D.LeaveTypeDto) {
    const s = (v: number | null | undefined) => (v == null ? null : String(v));
    return { ...dto, annualCredits: String(dto.annualCredits), carryoverMax: String(dto.carryoverMax), maxDaysPerEvent: s(dto.maxDaysPerEvent), documentAfterDays: s(dto.documentAfterDays) };
  }

  @Get('balances') @RequirePermissions()
  balances(@CurrentUser() u: AuthUser, @Query('employeeId') employeeId?: string, @Query('year') year?: string) {
    const id = employeeId ?? u.employeeId;
    if (!id) throw new BadRequestException('Your account is not linked to an employee record');
    return this.l.balances(u, id, year ? Number(year) : undefined);
  }
  @Get('ledger') @RequirePermissions()
  ledger(@CurrentUser() u: AuthUser, @Query('employeeId', ParseUUIDPipe) employeeId: string, @Query('leaveTypeId', ParseUUIDPipe) leaveTypeId: string, @Query('year') year: string) { return this.l.ledger(u, employeeId, leaveTypeId, Number(year)); }
  @Post('adjustments') @RequirePermissions('leave.manage')
  adjust(@Body() dto: D.LeaveAdjustDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.l.adjust(dto, actorOf(u, req)); }

  @Post('preview') @HttpCode(200) @RequirePermissions()
  preview(@Body() dto: D.LeaveApplyDto, @CurrentUser() u: AuthUser) { return this.l.preview(u, dto).then((p) => ({ days: p.days, needsDocument: p.needsDocument })); }
  @Post('applications') @RequirePermissions() @UseInterceptors(upload(env().maxUploadMb))
  apply(@Body() dto: D.LeaveApplyDto, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.l.apply(u, dto, file, actorOf(u, req)); }
  @Get('applications') @RequirePermissions()
  list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.l.list(u, q); }
  @Post('applications/:id/cancel') @HttpCode(200) @RequirePermissions()
  cancel(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.RemarksDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.l.cancel(u, id, dto.remarks, actorOf(u, req)); }
  @Get('applications/:id/attachment')
  async attachment(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const d = await this.l.attachment(u, id, actorOf(u, req));
    res.setHeader('Content-Type', d.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(d.fileName)}"`);
    return new StreamableFile(d.stream);
  }
  @Get('calendar') @RequirePermissions('leave.read')
  calendar(@CurrentUser() u: AuthUser, @Query() q: { from: string; to: string; departmentId?: string }) { return this.l.calendar(u, q); }
  @Get('utilization') @RequirePermissions('leave.read')
  utilization(@CurrentUser() u: AuthUser, @Query() q: { year?: string; companyId?: string }) { return this.l.utilization(u, q); }
}
