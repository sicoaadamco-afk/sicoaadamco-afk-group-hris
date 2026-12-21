import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import type { Request } from 'express';
import { CurrentUser, RequirePermissions } from '../../common/decorators';
import { clientInfo, type AuthUser } from '../../common/types';
import { CompanyDto, DepartmentDto, DivisionDto, DocumentTypeDto, LocationDto, LookupDto, SalaryGradeDto } from './org.dto';
import { OrgService } from './org.service';

@Controller()
export class OrgController {
  constructor(private readonly org: OrgService) {}

  private actor(user: AuthUser, req: Request) {
    return { user, ...clientInfo(req) };
  }

  // Companies
  @Get('companies') @RequirePermissions('org.read')
  companies(@CurrentUser() u: AuthUser) { return this.org.listCompanies(u); }
  @Post('companies') @RequirePermissions('org.manage')
  createCompany(@Body() dto: CompanyDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.createCompany({ ...dto }, this.actor(u, r)); }
  @Patch('companies/:id') @RequirePermissions('org.manage')
  updateCompany(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CompanyDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.updateCompany(id, { ...dto }, this.actor(u, r)); }

  // Divisions
  @Get('divisions') @RequirePermissions('org.read')
  divisions(@CurrentUser() u: AuthUser, @Query('companyId') companyId?: string) { return this.org.listDivisions(u, companyId); }
  @Post('divisions') @RequirePermissions('org.manage')
  createDivision(@Body() dto: DivisionDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.createDivision({ ...dto }, this.actor(u, r)); }
  @Patch('divisions/:id') @RequirePermissions('org.manage')
  updateDivision(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DivisionDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.updateDivision(id, { ...dto }, this.actor(u, r)); }

  // Departments
  @Get('departments') @RequirePermissions('org.read')
  departments(@CurrentUser() u: AuthUser, @Query('companyId') companyId?: string) { return this.org.listDepartments(u, companyId); }
  @Post('departments') @RequirePermissions('org.manage')
  createDepartment(@Body() dto: DepartmentDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.createDepartment({ ...dto }, this.actor(u, r)); }
  @Patch('departments/:id') @RequirePermissions('org.manage')
  updateDepartment(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DepartmentDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.updateDepartment(id, { ...dto }, this.actor(u, r)); }

  // Locations (branches, warehouses, plants, farms, labs, field sites)
  @Get('locations') @RequirePermissions('org.read')
  locations(@CurrentUser() u: AuthUser, @Query('companyId') companyId?: string) { return this.org.listLocations(u, companyId); }
  @Post('locations') @RequirePermissions('org.manage')
  createLocation(@Body() dto: LocationDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.createLocation({ ...dto }, this.actor(u, r)); }
  @Patch('locations/:id') @RequirePermissions('org.manage')
  updateLocation(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LocationDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.updateLocation(id, { ...dto }, this.actor(u, r)); }

  // Settings: salary grades, lookups, document types
  @Get('salary-grades') @RequirePermissions('org.read')
  salaryGrades() { return this.org.listSalaryGrades(); }
  @Post('salary-grades') @RequirePermissions('settings.manage')
  createSalaryGrade(@Body() dto: SalaryGradeDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.createSalaryGrade({ ...dto }, this.actor(u, r)); }
  @Patch('salary-grades/:id') @RequirePermissions('settings.manage')
  updateSalaryGrade(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SalaryGradeDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.updateSalaryGrade(id, { ...dto }, this.actor(u, r)); }

  @Get('lookups')
  lookups(@Query('category') category?: string) { return this.org.listLookups(category); }
  @Post('lookups') @RequirePermissions('settings.manage')
  createLookup(@Body() dto: LookupDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.createLookup({ ...dto }, this.actor(u, r)); }
  @Patch('lookups/:id') @RequirePermissions('settings.manage')
  updateLookup(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LookupDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.updateLookup(id, { ...dto }, this.actor(u, r)); }

  @Get('document-types')
  documentTypes() { return this.org.listDocumentTypes(); }
  @Post('document-types') @RequirePermissions('settings.manage')
  createDocumentType(@Body() dto: DocumentTypeDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.createDocumentType({ ...dto }, this.actor(u, r)); }
  @Patch('document-types/:id') @RequirePermissions('settings.manage')
  updateDocumentType(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DocumentTypeDto, @CurrentUser() u: AuthUser, @Req() r: Request) { return this.org.updateDocumentType(id, { ...dto }, this.actor(u, r)); }
}
