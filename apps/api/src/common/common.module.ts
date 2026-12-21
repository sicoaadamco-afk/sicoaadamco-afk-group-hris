import { Global, Module } from '@nestjs/common';
import { AccessService } from './access.service';
import { AuditService } from './audit.service';
import { CryptoService } from './crypto.service';
import { RulesService } from './rules.service';

@Global()
@Module({ providers: [AccessService, AuditService, CryptoService, RulesService], exports: [AccessService, AuditService, CryptoService, RulesService] })
export class CommonModule {}
