import { PrismaClient } from '@prisma/client';
import * as bcrypt from 'bcrypt';
import { forCreate } from '../src/tenant/tenant-nested-writes';

const DEFAULT_TENANT_ID = '00000000-0000-4000-a000-000000000001';

// El seed usa DIRECT_URL para evitar limitaciones de PgBouncer.
// tenant_id ya no tiene DEFAULT en la base (migración 020): se inyecta en cada creación,
// incluidas las anidadas, con el mismo helper que usa TenantPrismaService.
const prisma = new PrismaClient({
  datasources: {
    db: { url: process.env.DIRECT_URL ?? process.env.DATABASE_URL },
  },
}).$extends({
  query: {
    $allModels: {
      async create({ model, args, query }) {
        return query({ ...args, data: forCreate(model, args.data, DEFAULT_TENANT_ID) } as typeof args);
      },
      async upsert({ model, args, query }) {
        return query({ ...args, create: forCreate(model, args.create, DEFAULT_TENANT_ID) } as typeof args);
      },
    },
  },
});

async function main() {
  console.log('🌱 Seeding database...');

  // ── Usuarios ──────────────────────────────────────────────────────────────

  const users = [
    { email: 'admin@visionkit.com', name: 'Admin Principal', role: 'admin' as const },
    { email: 'gerente@visionkit.com', name: 'Gerente Principal', role: 'manager' as const },
    { email: 'optico1@visionkit.com', name: 'María García', role: 'optician' as const },
    { email: 'optico2@visionkit.com', name: 'Carlos Rodríguez', role: 'optician' as const },
  ];

  const createdUsers: Record<string, string> = {};
  for (const u of users) {
    const user = await prisma.user.upsert({
      where: { email: u.email },
      update: {},
      create: {
        ...u,
        passwordHash: await bcrypt.hash('123456', 10),
        status: 'active',
      },
    });
    createdUsers[u.email] = user.id;
    console.log(`✅ User: ${u.email}`);
  }

  // ── Clinic Settings ───────────────────────────────────────────────────────

  await prisma.clinicSettings.upsert({
    where: { id: '00000000-0000-0000-0000-000000000001' },
    update: {},
    create: {
      id: '00000000-0000-0000-0000-000000000001',
      name: 'Visión 20/20 HD',
      rfc: '1234567890',
      address: 'Av. Arce Nº 2345',
      city: 'La Paz',
      state: 'La Paz',
      zipCode: '0000',
      phone: '+591 2 244 1234',
      email: 'contacto@vision2020hd.com',
      taxRate: 0.13,
      currency: 'BOB',
    },
  });
  console.log('✅ Clinic settings created');

  // ── Pacientes ─────────────────────────────────────────────────────────────

  const patientsData = [
    {
      identificationId: '6543210',
      firstName: 'Ana',
      lastName: 'Mamani Choque',
      dateOfBirth: new Date('1985-05-15'),
      gender: 'female' as const,
      phone: '+591 71234567',
      email: 'ana.mamani@email.com',
      address: 'Av. 6 de Agosto Nº 2456',
      city: 'La Paz',
      state: 'La Paz',
      zipCode: '0000',
      status: 'frequent' as const,
      emergencyContact: {
        name: 'Pedro Mamani',
        relationship: 'Esposo',
        phone: '+591 76543210',
      },
    },
    {
      identificationId: '4567890',
      firstName: 'Roberto',
      lastName: 'Gutiérrez Rojas',
      dateOfBirth: new Date('1972-11-30'),
      gender: 'male' as const,
      phone: '+591 72345678',
      email: 'roberto.gutierrez@email.com',
      address: 'Calle Comercio Nº 789',
      city: 'La Paz',
      state: 'La Paz',
      zipCode: '0000',
      status: 'normal' as const,
      medicalConditions: ['Diabetes Tipo 2', 'Hipertensión'],
      emergencyContact: {
        name: 'Laura Rojas',
        relationship: 'Esposa',
        phone: '+591 79876543',
      },
      insurance: {
        provider: 'Caja Nacional de Salud',
        policyNumber: 'CNS-789456',
        groupNumber: 'GRP-001',
      },
    },
    {
      identificationId: '7890123',
      firstName: 'Sofía',
      lastName: 'Villarroel Terán',
      dateOfBirth: new Date('1995-03-20'),
      gender: 'female' as const,
      phone: '+591 73456789',
      email: 'sofia.villarroel@email.com',
      city: 'Santa Cruz de la Sierra',
      state: 'Santa Cruz',
      zipCode: '0000',
      status: 'normal' as const,
      emergencyContact: {
        name: 'Carmen Terán',
        relationship: 'Madre',
        phone: '+591 71234578',
      },
    },
    {
      identificationId: '3456789',
      firstName: 'Miguel',
      lastName: 'Quispe Condori',
      dateOfBirth: new Date('1968-07-08'),
      gender: 'male' as const,
      phone: '+591 74567890',
      address: 'Av. Heroínas Nº 321',
      city: 'Cochabamba',
      state: 'Cochabamba',
      zipCode: '0000',
      status: 'warning' as const,
      warningReason: 'Paciente con historial de pagos pendientes',
      allergies: ['Penicilina'],
      emergencyContact: {
        name: 'Rosa Condori',
        relationship: 'Hermana',
        phone: '+591 75678901',
      },
      insurance: {
        provider: 'Bisa Seguros',
        policyNumber: 'BIS-321654',
      },
    },
    {
      identificationId: '8901234',
      firstName: 'Carmen',
      lastName: 'Flores Mendoza',
      dateOfBirth: new Date('2001-09-12'),
      gender: 'female' as const,
      phone: '+591 75678901',
      email: 'carmen.flores@email.com',
      address: 'Av. Bolívar Nº 654',
      city: 'El Alto',
      state: 'La Paz',
      zipCode: '0000',
      status: 'normal' as const,
      emergencyContact: {
        name: 'Jorge Flores',
        relationship: 'Padre',
        phone: '+591 72123456',
      },
    },
  ];

  const createdPatients: string[] = [];
  for (const { emergencyContact, insurance, ...patient } of patientsData) {
    const existing = await prisma.patient.findUnique({
      where: { tenantId_identificationId: { tenantId: DEFAULT_TENANT_ID, identificationId: patient.identificationId } },
    });
    if (existing) {
      createdPatients.push(existing.id);
      console.log(`⏭️  Patient already exists: ${patient.firstName} ${patient.lastName}`);
      continue;
    }
    const created = await prisma.patient.create({
      data: {
        ...patient,
        emergencyContact: { create: emergencyContact },
        insurance: insurance ? { create: insurance } : undefined,
      },
    });
    createdPatients.push(created.id);
    console.log(`✅ Patient: ${patient.firstName} ${patient.lastName}`);
  }

  // ── Productos de inventario ───────────────────────────────────────────────

  const productsData = [
    {
      sku: 'ARZ-RB-001',
      name: 'Armazón Ray-Ban Classic',
      category: 'frames' as const,
      brand: 'Ray-Ban',
      model: 'RB3025',
      costPrice: 450,
      sellingPrice: 1200,
      stock: 15,
      minStock: 5,
      specifications: {
        frameType: 'full-rim',
        material: 'Metal',
        color: 'Dorado',
        lensSize: 52,
        bridge: 18,
        temple: 140,
      },
      supplier: {
        name: 'Distribuidora Óptica La Paz',
        contact: 'Ventas',
        email: 'ventas@distriopticalapaz.com.bo',
        phone: '+591 2 244 0011',
      },
    },
    {
      sku: 'ARZ-OAK-001',
      name: 'Armazón Oakley Sport',
      category: 'frames' as const,
      brand: 'Oakley',
      model: 'OX8046',
      costPrice: 600,
      sellingPrice: 1800,
      stock: 8,
      minStock: 3,
      specifications: {
        frameType: 'half-rim',
        material: 'Titanio',
        color: 'Negro',
        lensSize: 54,
        bridge: 17,
        temple: 138,
      },
      supplier: {
        name: 'Distribuidora Óptica La Paz',
        contact: 'Ventas',
        email: 'ventas@distriopticalapaz.com.bo',
        phone: '+591 2 244 0011',
      },
    },
    {
      sku: 'LENT-PRG-001',
      name: 'Lente Progresivo Varilux',
      category: 'lenses' as const,
      brand: 'Essilor',
      model: 'Varilux S Series',
      costPrice: 800,
      sellingPrice: 2500,
      stock: 20,
      minStock: 10,
      specifications: {
        lensType: 'progressive',
        lensMaterial: 'Policarbonato',
        index: 1.67,
        coatings: ['AR', 'UV400', 'Antirreflejo'],
      },
      supplier: {
        name: 'Essilor Andina',
        contact: 'Servicio al cliente',
        email: 'bolivia@essilor.com',
        phone: '+591 2 277 8899',
      },
    },
    {
      sku: 'LENT-MON-001',
      name: 'Lente Monofocal Transitions',
      category: 'lenses' as const,
      brand: 'Transitions',
      model: 'Gen 8',
      costPrice: 350,
      sellingPrice: 950,
      stock: 30,
      minStock: 15,
      specifications: {
        lensType: 'single-vision',
        lensMaterial: 'Orgánico',
        index: 1.5,
        coatings: ['Fotocromático', 'UV400'],
      },
      supplier: {
        name: 'Essilor Andina',
        contact: 'Servicio al cliente',
        email: 'bolivia@essilor.com',
        phone: '+591 2 277 8899',
      },
    },
    {
      sku: 'LC-ACUVUE-001',
      name: 'Lentes de Contacto Acuvue Oasys',
      category: 'contact_lenses' as const,
      brand: 'Acuvue',
      model: 'Oasys 1-Day',
      costPrice: 180,
      sellingPrice: 450,
      stock: 3,
      minStock: 10,
      specifications: {
        baseCurve: 8.5,
        diameter: 14.3,
        power: '-1.00 to -6.00',
      },
      supplier: {
        name: 'Johnson & Johnson Bolivia',
        email: 'optica.bolivia@jnj.com',
        phone: '+591 2 211 5566',
      },
    },
    {
      sku: 'SOL-RB-001',
      name: 'Lentes de Sol Ray-Ban Aviator',
      category: 'sunglasses' as const,
      brand: 'Ray-Ban',
      model: 'RB3025',
      costPrice: 500,
      sellingPrice: 1500,
      stock: 12,
      minStock: 5,
      specifications: {
        frameType: 'full-rim',
        material: 'Metal',
        color: 'Plateado',
        lensType: 'polarized',
        lensSize: 58,
      },
      supplier: {
        name: 'Distribuidora Óptica Nacional',
        contact: 'Ventas',
        email: 'ventas@distriboptica.com',
      },
    },
    {
      sku: 'ACC-CASE-001',
      name: 'Estuche Rígido Premium',
      category: 'accessories' as const,
      brand: 'VisionKit',
      costPrice: 50,
      sellingPrice: 150,
      stock: 40,
      minStock: 20,
      supplier: {
        name: 'Accesorios Ópticos Bolivia',
        phone: '+591 3 333 4455',
      },
    },
    {
      sku: 'SOL-SOL-001',
      name: 'Solución Limpiadora de Lentes',
      category: 'solutions' as const,
      brand: 'Alcon',
      model: 'Opti-Free',
      costPrice: 80,
      sellingPrice: 220,
      stock: 25,
      minStock: 10,
      supplier: {
        name: 'Alcon Cono Sur',
        email: 'ventas.bolivia@alcon.com',
        phone: '+591 2 277 3344',
      },
    },
    ...[
      { sku: 'LEN-MONO', name: 'Monofocal', group: 'design', price: 120 },
      { sku: 'LEN-BIFO', name: 'Bifocal', group: 'design', price: 280 },
      { sku: 'LEN-PROG', name: 'Progresivo', group: 'design', price: 650 },
      { sku: 'LEN-ORG', name: 'Orgánico blanco', group: 'material', price: 150 },
      { sku: 'LEN-MR8', name: 'MR8', group: 'material', price: 380 },
      { sku: 'LEN-BLUE', name: 'Blue Block', group: 'treatment', price: 220 },
      { sku: 'LEN-AR', name: 'Antirreflejo', group: 'treatment', price: 180 },
      { sku: 'LEN-FOTO', name: 'Fotocromático', group: 'treatment', price: 300 },
    ].map(({ sku, name, group, price }) => ({
      sku,
      name,
      category: 'lens_options' as const,
      costPrice: 0,
      sellingPrice: price,
      stock: 0,
      minStock: 0,
      specifications: { lensType: group },
      supplier: undefined,
    })),
  ];

  const createdProducts: string[] = [];
  for (const { specifications, supplier, ...product } of productsData) {
    const existing = await prisma.product.findUnique({ where: { tenantId_sku: { tenantId: DEFAULT_TENANT_ID, sku: product.sku } } });
    if (existing) {
      createdProducts.push(existing.id);
      console.log(`⏭️  Product already exists: ${product.name}`);
      continue;
    }
    const created = await prisma.product.create({
      data: {
        ...product,
        status: product.category === 'lens_options'
          ? 'in_stock'
          : product.stock === 0
          ? 'out_of_stock'
          : product.stock <= product.minStock
            ? 'low_stock'
            : 'in_stock',
        specifications: specifications ? { create: specifications } : undefined,
        supplier: supplier ? { create: supplier } : undefined,
      },
    });
    createdProducts.push(created.id);
    console.log(`✅ Product: ${product.name}`);
  }

  // ── Citas de prueba ───────────────────────────────────────────────────────

  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const tomorrow = new Date(today);
  tomorrow.setDate(tomorrow.getDate() + 1);

  const nextWeek = new Date(today);
  nextWeek.setDate(nextWeek.getDate() + 7);

  const optico1Id = createdUsers['optico1@visionkit.com'];
  const optico2Id = createdUsers['optico2@visionkit.com'];

  const appointmentsData = [
    {
      patientId: createdPatients[0],
      practitionerId: optico1Id,
      date: today,
      time: '09:00',
      type: 'eye_exam' as const,
      status: 'confirmed' as const,
      reason: 'Revisión anual de la vista',
    },
    {
      patientId: createdPatients[1],
      practitionerId: optico1Id,
      date: today,
      time: '10:00',
      type: 'followup' as const,
      status: 'scheduled' as const,
      reason: 'Seguimiento post-cirugía',
    },
    {
      patientId: createdPatients[2],
      practitionerId: optico2Id,
      date: today,
      time: '11:30',
      type: 'contact_lens_fitting' as const,
      status: 'scheduled' as const,
      reason: 'Adaptación de lentes de contacto',
    },
    {
      patientId: createdPatients[3],
      practitionerId: optico1Id,
      date: tomorrow,
      time: '09:30',
      type: 'eye_exam' as const,
      status: 'scheduled' as const,
      reason: 'Primera consulta',
    },
    {
      patientId: createdPatients[4],
      practitionerId: optico2Id,
      date: nextWeek,
      time: '14:00',
      type: 'frame_selection' as const,
      status: 'scheduled' as const,
      reason: 'Selección de armazón',
    },
  ];

  const adminId = createdUsers['admin@visionkit.com'];

  for (let i = 0; i < appointmentsData.length; i++) {
    const apt = appointmentsData[i];
    const duration = 30;
    const [h, m] = apt.time.split(':').map(Number);
    const total = h * 60 + m + duration;
    const endTime = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
    const appointmentNumber = `APT-SEED-${String(i + 1).padStart(3, '0')}`;
    const dateStr = apt.date.toISOString().split('T')[0];

    // Los enums en DB usan guiones (el @map en Prisma); mapear explícitamente
    const dbType: Record<string, string> = {
      eye_exam: 'eye-exam',
      contact_lens_fitting: 'contact-lens-fitting',
      frame_selection: 'frame-selection',
      followup: 'followup',
      emergency: 'emergency',
      adjustment: 'adjustment',
    };
    const dbStatus: Record<string, string> = {
      scheduled: 'scheduled',
      confirmed: 'confirmed',
      in_progress: 'in-progress',
      completed: 'completed',
      cancelled: 'cancelled',
      no_show: 'no-show',
    };

    // Usar SQL raw para evitar incompatibilidades con PgBouncer y campos de tipo Date
    await prisma.$executeRawUnsafe(`
      INSERT INTO appointments (
        id, tenant_id, appointment_number, patient_id, practitioner_id,
        date, time, duration, end_time, type, status,
        reason, reminder_sent, created_by_id, created_at, updated_at
      ) VALUES (
        gen_random_uuid(), $12::uuid, $1, $2::uuid, $3::uuid,
        $4::date, $5::time, $6, $7::time, $8::appointment_type, $9::appointment_status,
        $10, false, $11::uuid, now(), now()
      ) ON CONFLICT (tenant_id, appointment_number) DO NOTHING
    `,
      appointmentNumber,
      apt.patientId,
      apt.practitionerId,
      dateStr,
      apt.time,
      duration,
      endTime,
      dbType[apt.type] ?? apt.type,
      dbStatus[apt.status] ?? apt.status,
      apt.reason ?? null,
      adminId,
      DEFAULT_TENANT_ID,
    );
    console.log(`✅ Appointment: ${apt.type} at ${apt.time}`);
  }

  console.log('\n✅ Seed completed!');
  console.log(`   Users: ${users.length}`);
  console.log(`   Patients: ${patientsData.length}`);
  console.log(`   Products: ${productsData.length}`);
  console.log(`   Appointments: ${appointmentsData.length}`);
}

main()
  .catch(console.error)
  .finally(() => prisma.$disconnect());
