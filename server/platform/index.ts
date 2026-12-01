import { DynamicModule, Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { JwtAuthGuard } from './auth';
import { DatabaseModule } from './database';

export * from './auth';
export * from './automation';
export * from './configure-app';
export * from './database';
export * from './runtime-config';
export * from './jwt.util';

@Global()
@Module({})
export class PlatformModule {
  static forRoot(): DynamicModule {
    return {
      module: PlatformModule,
      imports: [DatabaseModule, ScheduleModule.forRoot()],
      providers: [
        {
          provide: APP_GUARD,
          useClass: JwtAuthGuard,
        },
      ],
      exports: [DatabaseModule],
    };
  }
}
