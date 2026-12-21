import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res, StreamableFile, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Request, Response } from 'express';
import { memoryStorage } from 'multer';
import { env } from '../../config/env';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { AssetsService, ASSET_CATEGORIES } from './assets.service';
import { OnboardingService } from './onboarding.service';
import * as D from './recruitment.dto';
import { RecruitmentService } from './recruitment.service';

const actorOf = (user: AuthUser, req: Request) => ({ user, ...clientInfo(req) });

@Controller('recruitment')
export class RecruitmentController {
  constructor(private readonly r: RecruitmentService) {}

  @Get('requisitions') @RequirePermissions()
  requisitions(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.r.listRequisitions(u, q); }
  @Post('requisitions') @RequirePermissions('requisition.create')
  createRequisition(@Body() dto: D.RequisitionDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.createRequisition(dto, actorOf(u, req)); }

  @Get('vacancies') @RequirePermissions('recruitment.read')
  vacancies(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.r.listVacancies(u, q); }
  @Post('vacancies') @RequirePermissions('recruitment.manage')
  createVacancy(@Body() dto: D.VacancyDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.createVacancy(dto, actorOf(u, req)); }
  @Patch('vacancies/:id') @RequirePermissions('recruitment.manage')
  updateVacancy(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.VacancyUpdateDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.updateVacancy(id, dto, actorOf(u, req)); }

  @Get('applicants') @RequirePermissions('recruitment.read')
  applicants(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.r.searchApplicants(u, q); }
  @Get('pipeline') @RequirePermissions('recruitment.read')
  pipeline(@CurrentUser() u: AuthUser, @Query('vacancyId') vacancyId?: string) { return this.r.pipeline(u, vacancyId); }
  @Post('applications') @RequirePermissions('recruitment.manage')
  apply(@Body() dto: D.ApplyDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.apply(dto, actorOf(u, req)); }
  @Get('applications/:id')
  application(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.r.application(u, id); }
  @Post('applications/:id/status') @HttpCode(200) @RequirePermissions('recruitment.manage')
  status(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.StatusDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.moveStatus(u, id, dto.status as never, dto.remarks, actorOf(u, req)); }
  @Put('applications/:id/background') @RequirePermissions('recruitment.manage')
  background(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.BackgroundDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.updateBackground(u, id, dto, actorOf(u, req)); }
  @Post('applications/:id/documents') @RequirePermissions('recruitment.manage')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: env().maxUploadMb * 1024 * 1024, files: 1 } }))
  upload(@Param('id', ParseUUIDPipe) id: string, @UploadedFile() file: Express.Multer.File, @Body('label') label: string, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.uploadDocument(u, id, file, label, actorOf(u, req)); }
  @Get('documents/:id/download')
  async download(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const d = await this.r.downloadDocument(u, id, actorOf(u, req));
    res.setHeader('Content-Type', d.mimeType);
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(d.fileName)}"`);
    return new StreamableFile(d.stream);
  }

  @Post('applications/:id/interviews') @RequirePermissions('recruitment.manage')
  schedule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.InterviewDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.scheduleInterview(u, id, dto, actorOf(u, req)); }
  @Get('interviews')
  upcoming(@CurrentUser() u: AuthUser) { return this.r.upcomingInterviews(u); }
  @Post('interviews/:id/evaluation') @HttpCode(200)
  evaluate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.EvaluationDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.evaluateInterview(u, id, dto, actorOf(u, req)); }
  @Post('interviews/:id/cancel') @HttpCode(200) @RequirePermissions('recruitment.manage')
  cancelInterview(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.cancelInterview(u, id, actorOf(u, req)); }

  @Post('applications/:id/offers') @RequirePermissions('recruitment.manage')
  offer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.OfferDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.createOffer(u, id, dto, actorOf(u, req)); }
  @Post('offers/:id/response') @HttpCode(200) @RequirePermissions('recruitment.manage')
  respond(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.OfferResponseDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.respondToOffer(u, id, dto.accepted, dto.reason, actorOf(u, req)); }
  @Post('offers/:id/hire') @HttpCode(200) @RequirePermissions('recruitment.manage', 'employee.create')
  hire(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.HireDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.r.hire(u, id, dto, actorOf(u, req)); }

  @Get('analytics') @RequirePermissions('recruitment.read')
  analytics(@CurrentUser() u: AuthUser, @Query() q: { from?: string; to?: string }) { return this.r.analytics(u, q); }
}

@Controller('onboarding')
export class OnboardingController {
  constructor(private readonly o: OnboardingService) {}

  @Get() list(@CurrentUser() u: AuthUser, @Query('status') status?: string) { return this.o.list(u, { status }); }
  @Get('report') @RequirePermissions('onboarding.manage') report(@CurrentUser() u: AuthUser) { return this.o.report(u); }
  @Post('tasks/:id') @HttpCode(200)
  task(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.TaskDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.o.completeTask(u, id, dto.status, dto.remarks, actorOf(u, req)); }
  @Get('templates') @RequirePermissions('onboarding.manage') templates() { return this.o.listTemplates(); }
  @Post('templates') @RequirePermissions('onboarding.manage')
  createTemplate(@Body() dto: D.TemplateDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.o.saveTemplate(null, dto, actorOf(u, req)); }
  @Put('templates/:id') @RequirePermissions('onboarding.manage')
  updateTemplate(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.TemplateDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.o.saveTemplate(id, dto, actorOf(u, req)); }
}

@Controller('assets')
export class AssetsController {
  constructor(private readonly a: AssetsService) {}

  @Get('categories') categories() { return ASSET_CATEGORIES; }
  @Get() @RequirePermissions('asset.read') list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.a.list(u, q); }
  @Post() @RequirePermissions('asset.manage') create(@Body() dto: D.AssetDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.create(dto, actorOf(u, req)); }
  @Patch(':id') @RequirePermissions('asset.manage') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.AssetUpdateDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.update(id, dto, actorOf(u, req)); }
  @Post(':id/issue') @RequirePermissions('asset.manage') issue(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.IssueDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.issue(id, dto, actorOf(u, req)); }
  @Post('assignments/:id/return') @HttpCode(200) @RequirePermissions('asset.manage') ret(@Param('id', ParseUUIDPipe) id: string, @Body() dto: D.ReturnDto, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.return(id, dto, actorOf(u, req)); }
  @Post('assignments/:id/acknowledge') @HttpCode(200) ack(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() req: Request) { return this.a.acknowledge(u, id, actorOf(u, req)); }
  @Get('employee/:employeeId') forEmployee(@Param('employeeId', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.a.forEmployee(u, id); }
}
