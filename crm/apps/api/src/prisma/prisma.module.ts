import { Global, Module } from '@nestjs/common';
import { FieldCrypto } from './field-crypto.service.js';
import { ModulesService } from './modules.service.js';
import { OrganizationContext } from './organization.service.js';
import { PrismaService } from './prisma.service.js';

@Global()
@Module({
  providers: [PrismaService, FieldCrypto, OrganizationContext, ModulesService],
  exports: [PrismaService, FieldCrypto, OrganizationContext, ModulesService],
})
export class PrismaModule {}
