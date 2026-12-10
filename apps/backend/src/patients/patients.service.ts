import { Injectable, NotFoundException } from '@nestjs/common';
import { uniqueNumber } from '../common/unique-number';
import { TenantPrismaService } from '../tenant/tenant-prisma.service';
import { CreatePatientDto } from './dto/create-patient.dto';
import { UpdatePatientDto } from './dto/update-patient.dto';

const PATIENT_INCLUDE = {
  insurance: true,
  emergencyContact: true,
};

@Injectable()
export class PatientsService {
  constructor(private tenantPrisma: TenantPrismaService) {}

  async findAll(search?: string) {
    return this.tenantPrisma.client.patient.findMany({
      where: search
        ? {
            OR: [
              { firstName: { contains: search, mode: 'insensitive' } },
              { lastName: { contains: search, mode: 'insensitive' } },
              { identificationId: { contains: search } },
              { phone: { contains: search } },
              { email: { contains: search, mode: 'insensitive' } },
            ],
          }
        : undefined,
      include: PATIENT_INCLUDE,
      orderBy: { lastName: 'asc' },
    });
  }

  async findOne(id: string) {
    const patient = await this.tenantPrisma.client.patient.findFirst({
      where: { id },
      include: PATIENT_INCLUDE,
    });
    if (!patient) throw new NotFoundException(`Paciente ${id} no encontrado`);
    return patient;
  }

  async create(dto: CreatePatientDto) {
    const { insurance, emergencyContact, ...data } = dto;
    const hasEmergencyContact =
      !!emergencyContact &&
      Object.values(emergencyContact).some((v) => v && String(v).trim());
    return this.tenantPrisma.client.patient.create({
      data: {
        ...data,
        // identification_id es unico; si no se envia se autogenera
        identificationId: data.identificationId?.trim() || uniqueNumber('SIN-ID'),
        dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : undefined,
        insurance: insurance ? { create: insurance } : undefined,
        emergencyContact: hasEmergencyContact
          ? { create: emergencyContact }
          : undefined,
      },
      include: PATIENT_INCLUDE,
    });
  }

  async update(id: string, dto: UpdatePatientDto) {
    await this.findOne(id);
    const { insurance, emergencyContact, ...data } = dto;
    return this.tenantPrisma.client.patient.update({
      where: { id },
      data: {
        ...data,
        dateOfBirth: data.dateOfBirth ? new Date(data.dateOfBirth) : undefined,
        insurance: insurance
          ? { upsert: { create: insurance, update: insurance } }
          : undefined,
        emergencyContact: emergencyContact
          ? { upsert: { create: emergencyContact, update: emergencyContact } }
          : undefined,
      },
      include: PATIENT_INCLUDE,
    });
  }

  async remove(id: string) {
    await this.findOne(id);
    return this.tenantPrisma.client.patient.delete({ where: { id } });
  }

  async getMedicalHistory(id: string) {
    await this.findOne(id);
    return this.tenantPrisma.client.medicalRecord.findMany({
      where: { patientId: id },
      orderBy: { date: 'desc' },
    });
  }

  async getSales(id: string) {
    await this.findOne(id);
    return this.tenantPrisma.client.sale.findMany({
      where: { patientId: id },
      include: { items: true },
      orderBy: { date: 'desc' },
    });
  }
}
