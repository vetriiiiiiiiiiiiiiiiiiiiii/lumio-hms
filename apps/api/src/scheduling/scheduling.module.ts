import { Module } from '@nestjs/common';
import { AppointmentsController } from './appointments.controller';
import { BookingEngine } from './booking.engine';
import { DoctorsController } from './doctors.controller';

@Module({
  controllers: [DoctorsController, AppointmentsController],
  providers: [BookingEngine],
  exports: [BookingEngine],
})
export class SchedulingModule {}
