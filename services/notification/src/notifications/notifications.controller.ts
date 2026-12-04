import { Controller, MessageEvent, Req, Sse, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { AuthenticatedRequest, JwtAuthGuard } from '@techstore/auth-nest';
import { Observable } from 'rxjs';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /**
   * Server-Sent Events con los cambios de estado de los pedidos del usuario autenticado.
   * Token solo por `Authorization: Bearer` (el navegador usa fetch-event-source, no EventSource),
   * así nunca viaja en la URL ni queda en logs de proxies.
   */
  @Sse('stream')
  @UseGuards(JwtAuthGuard)
  @ApiBearerAuth()
  @ApiOkResponse({ description: 'text/event-stream: eventos connected, order-status y heartbeat' })
  stream(@Req() req: AuthenticatedRequest): Observable<MessageEvent> {
    return this.notifications.streamFor(req.user.sub);
  }
}
