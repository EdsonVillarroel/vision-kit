import { MiddlewareConsumer, Module, NestModule } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ConfigModule } from '@nestjs/config';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ClsModule, ClsMiddleware } from 'nestjs-cls';
import { LoggerModule } from 'nestjs-pino';
import { randomUUID } from 'crypto';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { PrismaModule } from './prisma/prisma.module';
import { TenantModule } from './tenant/tenant.module';
import { TenantClsMiddleware } from './tenant/tenant-cls.middleware';
import { SubscriptionGuard } from './tenant/subscription.guard';
import { AuthModule } from './auth/auth.module';
import { PlatformAuthModule } from './platform-auth/platform-auth.module';
import { UsersModule } from './users/users.module';
import { PatientsModule } from './patients/patients.module';
import { AppointmentsModule } from './appointments/appointments.module';
import { MedicalRecordsModule } from './medical-records/medical-records.module';
import { ClinicalExamsModule } from './clinical-exams/clinical-exams.module';
import { InventoryModule } from './inventory/inventory.module';
import { SalesModule } from './sales/sales.module';
import { CommissionsModule } from './commissions/commissions.module';
import { SettingsModule } from './settings/settings.module';
import { UploadModule } from './upload/upload.module';
import { PublicModule } from './public/public.module';
import { PlatformModule } from './platform/platform.module';
import { SubscriptionsModule } from './subscriptions/subscriptions.module';
import { HealthModule } from './health/health.module';

@Module({
  imports: [
    // ── Variables de entorno (.env) ───────────────────────────────────────
    // IGNORE_ENV_FILE=1 (E2E): usar solo las variables del proceso, nunca el .env local con secretos reales
    ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: process.env.IGNORE_ENV_FILE === '1' }),
    // ── Logger estructurado (Pino) ────────────────────────────────────────
    // - JSON en producción (consumible por Datadog/Loki/CloudWatch)
    // - Pretty con colores en desarrollo
    // - Auto-redacta authorization, cookies y passwords en logs HTTP
    // - Inyecta requestId trazable por header x-request-id
    LoggerModule.forRoot({
      pinoHttp: {
        level: process.env.LOG_LEVEL || (process.env.NODE_ENV === 'production' ? 'info' : 'debug'),
        transport:
          process.env.NODE_ENV !== 'production'
            ? { target: 'pino-pretty', options: { singleLine: true, translateTime: 'HH:MM:ss' } }
            : undefined,
        redact: {
          paths: [
            'req.headers.authorization',
            'req.headers.cookie',
            'req.body.password',
            'req.body.passwordHash',
            'res.headers["set-cookie"]',
          ],
          censor: '[REDACTED]',
        },
        genReqId: (req, res) => {
          const id = (req.headers['x-request-id'] as string) || randomUUID();
          res.setHeader('x-request-id', id);
          return id;
        },
        customLogLevel: (_req, res, err) => {
          if (err || res.statusCode >= 500) return 'error';
          if (res.statusCode >= 400) return 'warn';
          return 'info';
        },
        // Silencia logs de healthcheck (ruido en uptime monitors)
        autoLogging: { ignore: (req) => req.url === '/api/v1/health' },
      },
    }),
    // ── CLS (continuation-local storage) — base para tenant context ───────
    ClsModule.forRoot({ global: true, middleware: { mount: false } }),
    // ── Rate limiting global ───────────────────────────────────────────────
    // Tres ventanas apiladas: burst / por minuto / por hora
    ThrottlerModule.forRoot([
      {
        name: 'short',       // burst protection: máx 10 req/seg por IP
        ttl: 1_000,
        limit: 10,
      },
      {
        name: 'medium',      // general: máx 100 req/min por IP
        ttl: 60_000,
        limit: 100,
      },
      {
        name: 'long',        // anti-scraping: máx 1 000 req/hora por IP
        ttl: 3_600_000,
        limit: 1_000,
      },
    ]),
    // ── Módulos de infraestructura ────────────────────────────────────────
    PrismaModule,
    TenantModule,  // @Global — provee TenantPrismaService, TenantGuard
    // ── Módulos de negocio ────────────────────────────────────────────────
    AuthModule,
    PlatformAuthModule,
    PlatformModule,
    UsersModule,
    PatientsModule,
    AppointmentsModule,
    MedicalRecordsModule,
    ClinicalExamsModule,
    InventoryModule,
    SalesModule,
    CommissionsModule,
    SettingsModule,
    UploadModule,
    PublicModule,
    SubscriptionsModule,
    HealthModule,
  ],
  providers: [
    // ThrottlerGuard aplicado globalmente a TODAS las rutas
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
    // SubscriptionGuard: verifica que el tenant tenga suscripción activa.
    // Solo actúa cuando hay tenantId en CLS (rutas tenant); las rutas public
    // y platform no tienen tenantId → pasan sin verificación.
    {
      provide: APP_GUARD,
      useClass: SubscriptionGuard,
    },
    // Filtro global de excepciones: sanitiza respuestas + envía a Sentry.
    {
      provide: APP_FILTER,
      useClass: AllExceptionsFilter,
    },
  ],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // ClsMiddleware DEBE ir primero: inicializa el contexto CLS por request.
    // Luego TenantClsMiddleware extrae el tenantId del JWT y lo guarda en CLS + request.
    // Sin este orden, cls.set() falla con "No CLS context available".
    consumer.apply(ClsMiddleware, TenantClsMiddleware).forRoutes('*');
  }
}
