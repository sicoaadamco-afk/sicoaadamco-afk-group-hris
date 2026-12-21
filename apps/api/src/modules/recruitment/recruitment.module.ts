import { Module } from '@nestjs/common';
import { EmployeesModule } from '../employees/employees.module';
import { AssetsService } from './assets.service';
import { OnboardingService } from './onboarding.service';
import { AssetsController, OnboardingController, RecruitmentController } from './recruitment.controller';
import { RecruitmentService } from './recruitment.service';

@Module({
  imports: [EmployeesModule],
  controllers: [RecruitmentController, OnboardingController, AssetsController],
  providers: [RecruitmentService, OnboardingService, AssetsService],
  exports: [RecruitmentService, AssetsService],
})
export class RecruitmentModule {}
