import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import {
  attendanceEventSchema,
  attendanceListQuerySchema,
  type AttendancePerson,
  attendanceSettingsSchema,
  type AttendanceSettingsView,
  leaveCreateSchema,
  leaveListQuerySchema,
  type LeaveView,
  monthlyQuerySchema,
  type MonthlyRow,
  type MyAttendanceView,
  shiftCloseSchema,
  type ShiftTrackView,
  type ShiftView,
  trackingConsentSchema,
  trackingPointsSchema,
} from '@flydesk/shared';
import type { z } from 'zod';
import { Can, RequiresModule, Staff } from '../auth/decorators.js';
import type { StaffActor } from '../auth/principal.js';
import { ApiZodBody, ZodBody, ZodPipe } from '../common/zod.js';
import { AttendanceService } from './attendance.service.js';

/** Attendance with location and live tracking (ADR 0048). */
@ApiTags('attendance')
@Controller('attendance')
@RequiresModule('attendance')
export class AttendanceController {
  constructor(private readonly attendance: AttendanceService) {}

  @Can('attendance.record')
  @Get('me')
  me(@Staff() actor: StaffActor): Promise<MyAttendanceView> {
    return this.attendance.me(actor);
  }

  @Can('attendance.record')
  @Post('sign-in')
  @ApiZodBody(attendanceEventSchema)
  signIn(
    @Staff() actor: StaffActor,
    @ZodBody(attendanceEventSchema) body: z.output<typeof attendanceEventSchema>,
  ): Promise<MyAttendanceView> {
    return this.attendance.signIn(actor, body);
  }

  @Can('attendance.record')
  @Post('sign-out')
  @ApiZodBody(attendanceEventSchema)
  signOut(
    @Staff() actor: StaffActor,
    @ZodBody(attendanceEventSchema) body: z.output<typeof attendanceEventSchema>,
  ): Promise<MyAttendanceView> {
    return this.attendance.signOut(actor, body);
  }

  @Can('attendance.record')
  @Put('tracking-consent')
  @ApiZodBody(trackingConsentSchema)
  consent(
    @Staff() actor: StaffActor,
    @ZodBody(trackingConsentSchema) body: z.output<typeof trackingConsentSchema>,
  ): Promise<MyAttendanceView> {
    return this.attendance.setConsent(actor, body.consent);
  }

  /** Points from the person's own device (batched; points taken offline come later). */
  @Can('attendance.record')
  @Post('points')
  @ApiZodBody(trackingPointsSchema)
  points(
    @Staff() actor: StaffActor,
    @ZodBody(trackingPointsSchema) body: z.output<typeof trackingPointsSchema>,
  ): Promise<{ stored: number }> {
    return this.attendance.addPoints(actor, body);
  }

  @Can('attendance.record')
  @Get('settings')
  settings(@Staff() actor: StaffActor): Promise<AttendanceSettingsView> {
    return this.attendance.settings(actor);
  }

  @Can('attendance.manage')
  @Put('settings')
  @ApiZodBody(attendanceSettingsSchema)
  saveSettings(
    @Staff() actor: StaffActor,
    @ZodBody(attendanceSettingsSchema) body: z.output<typeof attendanceSettingsSchema>,
  ): Promise<AttendanceSettingsView> {
    return this.attendance.saveSettings(actor, body);
  }

  @Can('attendance.read')
  @Get('people')
  people(@Staff() actor: StaffActor): Promise<AttendancePerson[]> {
    return this.attendance.people(actor);
  }

  @Can('attendance.read')
  @Get('shifts')
  list(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(attendanceListQuerySchema)) q: z.output<typeof attendanceListQuerySchema>,
  ): Promise<ShiftView[]> {
    return this.attendance.list(actor, q);
  }

  @Can('attendance.read')
  @Get('shifts/:id/track')
  track(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<ShiftTrackView> {
    return this.attendance.track(actor, id);
  }

  @Can('attendance.manage')
  @Post('shifts/:id/close')
  @ApiZodBody(shiftCloseSchema)
  close(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
    @ZodBody(shiftCloseSchema) body: z.output<typeof shiftCloseSchema>,
  ): Promise<ShiftView> {
    return this.attendance.close(actor, id, body.note ?? null);
  }

  /** The person marks their late, absent and leave notices as seen (ADR 0049). */
  @Can('attendance.record')
  @Put('notices/read')
  readNotices(@Staff() actor: StaffActor): Promise<MyAttendanceView> {
    return this.attendance.readNotices(actor);
  }

  /** Late, present, leave and absent days per person for a month (ADR 0049). */
  @Can('attendance.read')
  @Get('monthly')
  monthly(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(monthlyQuerySchema)) q: z.output<typeof monthlyQuerySchema>,
  ): Promise<MonthlyRow[]> {
    return this.attendance.monthly(actor, q);
  }

  @Can('attendance.read')
  @Get('leave')
  leaves(
    @Staff() actor: StaffActor,
    @Query(new ZodPipe(leaveListQuerySchema)) q: z.output<typeof leaveListQuerySchema>,
  ): Promise<LeaveView[]> {
    return this.attendance.leaves(actor, q);
  }

  @Can('attendance.manage')
  @Post('leave')
  @ApiZodBody(leaveCreateSchema)
  addLeave(
    @Staff() actor: StaffActor,
    @ZodBody(leaveCreateSchema) body: z.output<typeof leaveCreateSchema>,
  ): Promise<LeaveView[]> {
    return this.attendance.addLeave(actor, body);
  }

  @Can('attendance.manage')
  @Delete('leave/:id')
  @HttpCode(204)
  deleteLeave(
    @Staff() actor: StaffActor,
    @Param('id', new ParseUUIDPipe()) id: string,
  ): Promise<void> {
    return this.attendance.deleteLeave(actor, id);
  }
}
