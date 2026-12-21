import { Controller, Get, Query } from '@nestjs/common';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import type { AuthUser } from '../../common/types';
import { DashboardService } from './dashboard.service';

@Controller('dashboard')
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get() @RequirePermissions('dashboard.view', 'employee.read')
  overview(@CurrentUser() u: AuthUser, @Query('companyId') companyId?: string, @Query('departmentId') departmentId?: string, @Query('locationId') locationId?: string) {
    return this.dashboard.overview(u, { companyId, departmentId, locationId });
  }
}
