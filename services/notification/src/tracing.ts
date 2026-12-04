// Se importa antes que nada en main.ts: OpenTelemetry debe parchear los módulos al cargarse.
import { startTracing } from '@techstore/nest-common/tracing';

startTracing('notification');
