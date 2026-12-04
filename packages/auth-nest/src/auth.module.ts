import { DynamicModule, Global, Module } from '@nestjs/common';
import { JwtAuthGuard } from './jwt-auth.guard';
import { KEYCLOAK_AUTH_OPTIONS, KeycloakAuthOptions, keycloakAuthOptionsFromEnv } from './options';
import { RolesGuard } from './roles.guard';

/** Registra JwtAuthGuard y RolesGuard con la configuración del realm de Keycloak. */
@Global()
@Module({})
export class KeycloakAuthModule {
  static forRoot(options: KeycloakAuthOptions = keycloakAuthOptionsFromEnv()): DynamicModule {
    return {
      module: KeycloakAuthModule,
      providers: [{ provide: KEYCLOAK_AUTH_OPTIONS, useValue: options }, JwtAuthGuard, RolesGuard],
      exports: [KEYCLOAK_AUTH_OPTIONS, JwtAuthGuard, RolesGuard],
    };
  }
}
