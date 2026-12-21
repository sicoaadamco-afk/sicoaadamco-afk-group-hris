import { Global, Module } from '@nestjs/common';
import { NotificationsService } from './notifications.service';
import { SchedulerService } from './scheduler.service';
import { ApprovalsController, NotificationsController, WorkflowsController } from './workflow.controller';
import { WorkflowService } from './workflow.service';

@Global()
@Module({
  controllers: [ApprovalsController, WorkflowsController, NotificationsController],
  providers: [WorkflowService, NotificationsService, SchedulerService],
  exports: [WorkflowService, NotificationsService, SchedulerService],
})
export class WorkflowModule {}
