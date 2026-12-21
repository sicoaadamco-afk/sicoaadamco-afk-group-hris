import { Module } from '@nestjs/common';
import { EmployeesModule } from '../employees/employees.module';
import { AttendanceService } from './attendance.service';
import { LeaveService } from './leave.service';
import { AttendanceController, LeaveController } from './time.controller';

@Module({
  imports: [EmployeesModule],
  controllers: [AttendanceController, LeaveController],
  providers: [AttendanceService, LeaveService],
  exports: [AttendanceService, LeaveService],
})
export class TimeModule {}
