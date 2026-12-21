import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { CreateUserDto, RoleDto, SetRolesDto, UpdateRoleDto, UpdateUserDto } from './security.dto';
import { SecurityService } from './security.service';

const actorOf = (user: AuthUser, req: Request) => ({ user, ...clientInfo(req) });

@Controller()
export class SecurityController {
  constructor(private readonly security: SecurityService) {}

  @Get('users') @RequirePermissions('user.read')
  users(@Query() q: Record<string, string>) { return this.security.listUsers(q); }

  @Post('users') @RequirePermissions('user.manage')
  createUser(@Body() dto: CreateUserDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.security.createUser(dto, actorOf(u, r)); }

  @Patch('users/:id') @RequirePermissions('user.manage')
  updateUser(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateUserDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.security.updateUser(id, dto, actorOf(u, r)); }

  @Put('users/:id/roles') @RequirePermissions('user.manage')
  setRoles(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetRolesDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.security.setRoles(id, dto.roles, actorOf(u, r)); }

  @Post('users/:id/reset-password') @HttpCode(200) @RequirePermissions('user.manage')
  reset(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.security.resetPassword(id, actorOf(u, r)); }

  @Post('users/:id/unlock') @HttpCode(200) @RequirePermissions('user.manage')
  unlock(@Param('id', ParseUUIDPipe) id: string, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.security.unlock(id, actorOf(u, r)); }

  @Get('roles') @RequirePermissions('user.read')
  roles() { return this.security.listRoles(); }

  @Get('permissions') @RequirePermissions('user.read')
  permissions() { return this.security.listPermissions(); }

  @Post('roles') @RequirePermissions('role.manage')
  createRole(@Body() dto: RoleDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.security.createRole(dto, actorOf(u, r)); }

  @Put('roles/:id') @RequirePermissions('role.manage')
  updateRole(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.security.updateRole(id, dto, actorOf(u, r)); }

  @Get('audit-logs') @RequirePermissions('audit.read')
  audit(@CurrentUser() u: AuthUser, @Query() q: Record<string, string>) { return this.security.auditLog(u, q); }
}
