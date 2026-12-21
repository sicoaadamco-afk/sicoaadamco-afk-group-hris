import { Module } from '@nestjs/common';
import { ChangeRequestsService } from './change-requests.service';
import { DocumentsService } from './documents.service';
import { ChangeRequestsController, DocumentsController, EmployeesController, MeController } from './employees.controller';
import { EmployeesService } from './employees.service';
import { StorageService } from './storage.service';

@Module({
  controllers: [EmployeesController, DocumentsController, ChangeRequestsController, MeController],
  providers: [EmployeesService, ChangeRequestsService, DocumentsService, StorageService],
  exports: [EmployeesService, ChangeRequestsService, StorageService, DocumentsService],
})
export class EmployeesModule {}
