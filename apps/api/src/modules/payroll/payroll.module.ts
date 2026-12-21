import { Module } from '@nestjs/common';
import { LoansBenefitsService } from './loans-benefits.service';
import { LoansBenefitsController, PayrollController } from './payroll.controller';
import { PayrollService } from './payroll.service';

@Module({
  controllers: [PayrollController, LoansBenefitsController],
  providers: [PayrollService, LoansBenefitsService],
  exports: [PayrollService, LoansBenefitsService],
})
export class PayrollModule {}
