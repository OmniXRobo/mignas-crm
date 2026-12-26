import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { type ApiKeyCreated, apiKeyInputSchema, type ApiKeySetup } from '@flydesk/shared';
import type { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody } from '../common/zod.js';
import { ApiKeysService } from './api-keys.service.js';

/** Settings > Connected apps (ADR 0072). */
@ApiTags('api-keys')
@Controller('api-keys')
export class ApiKeysController {
  constructor(private readonly keys: ApiKeysService) {}

  @Can('api_key.manage')
  @Get()
  setup(@Staff() actor: StaffActor): Promise<ApiKeySetup> {
    return this.keys.setup(actor);
  }

  /** The answer is the only time the key is shown. */
  @Can('api_key.manage')
  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiZodBody(apiKeyInputSchema)
  create(
    @Staff() actor: StaffActor,
    @ZodBody(apiKeyInputSchema) body: z.output<typeof apiKeyInputSchema>,
  ): Promise<ApiKeyCreated> {
    return this.keys.create(actor, body);
  }

  @Can('api_key.manage')
  @Delete(':id')
  @HttpCode(204)
  async revoke(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    await this.keys.revoke(actor, id);
  }
}
