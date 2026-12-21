import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { PositionDto } from './positions.dto';
import { PositionsService } from './positions.service';

@Controller('positions')
export class PositionsController {
  constructor(private readonly positions: PositionsService) {}

  /** Positions with the manpower complement (approved vs. actual, vacancies). */
  @Get() @RequirePermissions('position.read')
  list(@CurrentUser() u: AuthUser, @Query('companyId') companyId?: string, @Query('departmentId') departmentId?: string) {
    return this.positions.complement(u, { companyId, departmentId });
  }

  @Post() @RequirePermissions('position.manage')
  create(@Body() dto: PositionDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.positions.create(dto, { user: u, ...clientInfo(r) });
  }

  @Patch(':id') @RequirePermissions('position.manage')
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PositionDto, @CurrentUser() u: AuthUser, @Req() r: Request) {
    return this.positions.update(id, dto, { user: u, ...clientInfo(r) });
  }
}
