import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Query, Req } from '@nestjs/common';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsNumberString, IsOptional, IsString, IsUUID, MaxLength, MinLength, ValidateNested } from 'class-validator';
import type { Request } from 'express';
import { AllowPendingPassword, CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { NotificationsService } from './notifications.service';
import { TRANSACTION_TYPES, WorkflowService } from './workflow.service';

class ApproverDto {
  @IsIn(['SUPERVISOR', 'DEPARTMENT_HEAD', 'ROLE']) type: 'SUPERVISOR' | 'DEPARTMENT_HEAD' | 'ROLE';
  @IsOptional() @IsString() @MaxLength(40) roleCode?: string;
}
class StepDto {
  @IsString() @MinLength(2) @MaxLength(80) name: string;
  @ValidateNested() @Type(() => ApproverDto) approver: ApproverDto;
}
class WorkflowDto {
  @IsString() transactionType: string;
  @IsString() @MinLength(3) @MaxLength(120) name: string;
  @IsOptional() @IsUUID() companyId?: string | null;
  @IsOptional() @IsNumberString() minAmount?: string | null;
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(8) @ValidateNested({ each: true }) @Type(() => StepDto) steps: StepDto[];
  @IsOptional() @IsBoolean() isActive?: boolean;
}
class DecideDto {
  @IsOptional() @IsString() @MaxLength(1000) remarks?: string;
}
class ReassignDto {
  @IsUUID() userId: string;
  @IsOptional() @IsString() @MaxLength(500) remarks?: string;
}
class PrefDto {
  @IsString() type: string;
  @IsBoolean() inApp: boolean;
  @IsBoolean() email: boolean;
}
class PrefsDto {
  @IsArray() @ValidateNested({ each: true }) @Type(() => PrefDto) items: PrefDto[];
}

const actorOf = (user: AuthUser, req: Request) => ({ user, ...clientInfo(req) });

@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly wf: WorkflowService) {}

  @Get('inbox') inbox(@CurrentUser() u: AuthUser) { return this.wf.inbox(u); }
  @Get('types') types() { return Object.entries(TRANSACTION_TYPES).map(([code, label]) => ({ code, label })); }
  @Get() list(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.wf.list(u, q); }
  @Get(':id') detail(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.wf.detail(id, u); }

  @Post(':id/approve') @HttpCode(200)
  approve(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.wf.decide(id, 'APPROVE', dto.remarks, actorOf(u, r)); }

  @Post(':id/reject') @HttpCode(200)
  reject(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DecideDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.wf.decide(id, 'REJECT', dto.remarks, actorOf(u, r)); }

  @Post(':id/cancel') @HttpCode(200)
  cancel(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.wf.cancel(id, actorOf(u, r)); }

  @Post(':id/reassign') @HttpCode(200)
  reassign(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ReassignDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.wf.reassign(id, dto.userId, dto.remarks, actorOf(u, r)); }
}

@Controller('workflows')
export class WorkflowsController {
  constructor(private readonly wf: WorkflowService) {}

  @Get() @RequirePermissions('workflow.manage') list() { return this.wf.listDefinitions(); }
  @Post() @RequirePermissions('workflow.manage')
  create(@Body() dto: WorkflowDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.wf.saveDefinition(null, dto, actorOf(u, r)); }
  @Put(':id') @RequirePermissions('workflow.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WorkflowDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.wf.saveDefinition(id, dto, actorOf(u, r)); }
}

@Controller('notifications')
export class NotificationsController {
  constructor(private readonly n: NotificationsService) {}

  @AllowPendingPassword() @Get()
  async list(@CurrentUser() u: AuthUser, @Query('unread') unread?: string) {
    return { items: await this.n.list(u.id, unread === 'true'), unread: await this.n.unreadCount(u.id) };
  }
  @Post('read-all') @HttpCode(204) readAll(@CurrentUser() u: AuthUser) { return this.n.markRead(u.id); }
  @Post(':id/read') @HttpCode(204) read(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser) { return this.n.markRead(u.id, id); }
  @Get('preferences') prefs(@CurrentUser() u: AuthUser) { return this.n.preferences(u.id); }
  @Put('preferences') setPrefs(@CurrentUser() u: AuthUser, @Body() dto: PrefsDto) { return this.n.setPreferences(u.id, dto.items); }
}
