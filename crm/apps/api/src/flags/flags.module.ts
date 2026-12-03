import { Module } from '@nestjs/common';
import { FlagsController } from './flags.controller.js';
import { ModulesController } from './modules.controller.js';

@Module({ controllers: [FlagsController, ModulesController] })
export class FlagsModule {}
