import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  UseInterceptors,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  alertPhoneSchema,
  appointmentInputSchema,
  appointmentListQuerySchema,
  appointmentPatchSchema,
  type AppointmentPerson,
  appointmentSettingsSchema,
  type AppointmentSettingsView,
  type AppointmentView,
  MEETING_PROVIDERS,
  meetingLinkSchema,
  type MeetingLinkView,
  meetingProviderSetupSchema,
  type MeetingProvidersView,
} from '@flydesk/shared';
import { z } from 'zod';
import { Can, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { LiveInterceptor } from '../live/live.interceptor.js';
import { AppointmentsService } from './appointments.service.js';
import { MeetingLinksService } from './meeting-links.service.js';

const providerParam = z.object({ provider: z.enum(MEETING_PROVIDERS) });

@ApiTags('appointments')
@Controller('appointments')
@UseInterceptors(LiveInterceptor)
export class AppointmentsController {
  constructor(
    private readonly appointments: AppointmentsService,
    private readonly links: MeetingLinksService,
  ) {}

  @Can('conversation.read')
  @Get()
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(appointmentListQuerySchema)) q: z.output<typeof appointmentListQuerySchema>,
  ): Promise<AppointmentView[]> {
    return this.appointments.list(actor, q);
  }

  @Can('conversation.read')
  @Get('alarms')
  alarms(@Staff() actor: StaffActor): Promise<AppointmentView[]> {
    return this.appointments.alarms(actor);
  }

  @Can('conversation.reply')
  @Get('people')
  people(@Staff() actor: StaffActor): Promise<AppointmentPerson[]> {
    return this.appointments.people(actor);
  }

  @Can('conversation.reply')
  @Get('settings')
  settings(@Staff() actor: StaffActor): Promise<AppointmentSettingsView> {
    return this.appointments.settings(actor);
  }

  @Can('integration.manage')
  @Put('settings')
  @ApiZodBody(appointmentSettingsSchema)
  saveSettings(
    @Staff() actor: StaffActor,
    @ZodBody(appointmentSettingsSchema) body: z.output<typeof appointmentSettingsSchema>,
  ): Promise<AppointmentSettingsView> {
    return this.appointments.saveSettings(actor, body);
  }

  /** The business's own Zoom and Google Meet accounts (ADR 0046); secrets are never returned. */
  @Can('conversation.reply')
  @Get('meeting-providers')
  meetingProviders(@Staff() actor: StaffActor): Promise<MeetingProvidersView> {
    return this.links.view(actor);
  }

  @Can('integration.manage')
  @Put('meeting-providers')
  @ApiZodBody(meetingProviderSetupSchema)
  saveMeetingProvider(
    @Staff() actor: StaffActor,
    @ZodBody(meetingProviderSetupSchema) body: z.output<typeof meetingProviderSetupSchema>,
  ): Promise<MeetingProvidersView> {
    return this.links.save(actor, body);
  }

  @Can('integration.manage')
  @Delete('meeting-providers/:provider')
  @HttpCode(204)
  async removeMeetingProvider(
    @Staff() actor: StaffActor,
    @Param(new ZodPipe(providerParam)) p: z.output<typeof providerParam>,
  ): Promise<void> {
    await this.links.remove(actor, p.provider);
  }

  /** Makes a Zoom or Google Meet link for an appointment in this chat. */
  @Can('conversation.reply')
  @Post('meeting-link')
  @ApiZodBody(meetingLinkSchema)
  meetingLink(
    @Staff() actor: StaffActor,
    @ZodBody(meetingLinkSchema) body: z.output<typeof meetingLinkSchema>,
  ): Promise<MeetingLinkView> {
    return this.links.create(actor, body);
  }

  /** The signed-in person's own WhatsApp number for appointment messages. */
  @Get('my-whatsapp')
  myWhatsApp(@Staff() actor: StaffActor): Promise<{ phone: string | null }> {
    return this.appointments.alertPhone(actor);
  }

  @Put('my-whatsapp')
  @HttpCode(204)
  @ApiZodBody(alertPhoneSchema)
  async setMyWhatsApp(
    @Staff() actor: StaffActor,
    @ZodBody(alertPhoneSchema) body: z.output<typeof alertPhoneSchema>,
  ): Promise<void> {
    await this.appointments.setAlertPhone(actor, body.phone);
  }

  @Can('conversation.reply')
  @Post()
  @ApiZodBody(appointmentInputSchema)
  create(
    @Staff() actor: StaffActor,
    @ZodBody(appointmentInputSchema) body: z.output<typeof appointmentInputSchema>,
  ): Promise<AppointmentView> {
    return this.appointments.create(actor, body);
  }

  @Can('conversation.read')
  @Get(':id')
  get(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<AppointmentView> {
    return this.appointments.get(actor, id);
  }

  @Can('conversation.read')
  @Patch(':id')
  @ApiZodBody(appointmentPatchSchema)
  update(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(appointmentPatchSchema) body: z.output<typeof appointmentPatchSchema>,
  ): Promise<AppointmentView> {
    return this.appointments.update(actor, id, body);
  }
}
