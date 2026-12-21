import { Body, Controller, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { env } from '../../config/env';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { ChangeRequestsService } from './change-requests.service';
import { DocumentsService, type UploadMeta } from './documents.service';
import { CreateChangeRequestDto, CreateEmployeeDto, DecisionDto, RejectDto, UpdatePersonalDto } from './employees.dto';
import { EmployeesService } from './employees.service';

const actorOf = (user: AuthUser, req: Request) => ({ user, ...clientInfo(req) });

@Controller('employees')
export class EmployeesController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly changes: ChangeRequestsService,
    private readonly documents: DocumentsService,
  ) {}

  @Get() @RequirePermissions('employee.read')
  list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    return this.employees.list(u, q);
  }

  @Get('export.xlsx') @RequirePermissions('employee.read', 'report.export')
  @Header('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
  async export(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>, @Req() r: Request, @Res({ passthrough: true }) res: Response) {
    const buf = await this.employees.exportMasterlist(u, q, actorOf(u, r));
    res.setHeader('Content-Disposition', `attachment; filename="employee-masterlist-${new Date().toISOString().slice(0, 10)}.xlsx"`);
    return new StreamableFile(buf);
  }

  @Get('org-chart') @RequirePermissions('employee.read')
  orgChart(@CurrentUser() u: AuthUser, @Query('companyId') companyId?: string) {
    return this.employees.orgChart(u, companyId);
  }

  @Post() @RequirePermissions('employee.create')
  create(@Body() dto: CreateEmployeeDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.employees.create(dto, actorOf(u, r));
  }

  @Get(':id') @RequirePermissions('employee.read')
  detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.employees.detail(u, id);
  }

  @Get(':id/history') @RequirePermissions('employee.read')
  history(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    return this.employees.history(u, id);
  }

  @Patch(':id/personal') @RequirePermissions('employee.update')
  updatePersonal(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdatePersonalDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.employees.updatePersonal(id, dto, actorOf(u, r));
  }

  @Post(':id/gov-ids/reveal') @HttpCode(200) @RequirePermissions('employee.govid.read')
  reveal(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.employees.revealGovIds(id, actorOf(u, r));
  }

  @Post(':id/archive') @HttpCode(200) @RequirePermissions('employee.archive')
  archive(@Param('id', ParseUUIDPipe) id: string, @Body() body: DecisionDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.employees.archive(id, body.remarks, actorOf(u, r));
  }

  @Post(':id/change-requests') @RequirePermissions('changerequest.create')
  requestChange(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateChangeRequestDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.changes.create(id, dto, actorOf(u, r));
  }

  @Get(':id/documents')
  docs(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Query('history') history?: string) {
    return this.documents.list(u, id, history === 'true');
  }

  @Get(':id/documents/completeness') @RequirePermissions('document.read')
  async completeness(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) {
    await this.documents.list(u, id); // scope check
    return this.employees.completeness(id);
  }

  @Post(':id/documents') @RequirePermissions('document.upload')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: env().maxUploadMb * 1024 * 1024, files: 1 } }))
  upload(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File, @Body() meta: UploadMeta, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.documents.upload(id, file, meta, actorOf(u, r));
  }
}

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get(':id/download')
  async download(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request, @Res({ passthrough: true }) res: Response) {
    const d = await this.documents.download(u, id, actorOf(u, r));
    res.setHeader('Content-Type', d.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(d.fileName)}"`);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(d.stream);
  }
}

@Controller('change-requests')
export class ChangeRequestsController {
  constructor(private readonly changes: ChangeRequestsService) {}

  @Get()
  list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) {
    return this.changes.list(u, q);
  }

  @Post(':id/approve') @HttpCode(200) @RequirePermissions('changerequest.approve')
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecisionDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.changes.approve(id, dto.remarks, actorOf(u, r));
  }

  @Post(':id/reject') @HttpCode(200) @RequirePermissions('changerequest.approve')
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RejectDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.changes.reject(id, dto.remarks, actorOf(u, r));
  }

  @Post(':id/cancel') @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.changes.cancel(id, actorOf(u, r));
  }
}

/** Employee self-service: the signed-in employee's own record. */
@Controller('me')
export class MeController {
  constructor(
    private readonly employees: EmployeesService,
    private readonly documents: DocumentsService,
  ) {}

  @Get('profile') @RequirePermissions('self.view')
  async profile(@CurrentUser() u: AuthUser) {
    if (!u.employeeId) return { employee: null };
    const selfUser: AuthUser = {
      ...u,
      grants: [{ roleCode: 'SELF', scope: 'SELF', companyId: null, departmentId: null, permissions: new Set(['employee.read']) }],
    };
    return { employee: await this.employees.detail(selfUser, u.employeeId) };
  }

  @Get('documents') @RequirePermissions('self.view')
  async docs(@CurrentUser() u: AuthUser) {
    if (!u.employeeId) return [];
    return this.documents.list(u, u.employeeId);
  }
}
