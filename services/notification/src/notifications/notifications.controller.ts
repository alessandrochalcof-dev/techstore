import { Controller, MessageEvent, Req, Sse, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiQuery, ApiTags } from '@nestjs/swagger';
import { AllowQueryToken, AuthenticatedRequest, JwtAuthGuard } from '@techstore/nest-common';
import { Observable } from 'rxjs';
import { NotificationsService } from './notifications.service';

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  /**
   * Server-Sent Events con los cambios de estado de los pedidos del usuario autenticado.
   * Token por `Authorization: Bearer` o, para EventSource del navegador, `?access_token=`.
   */
  @Sse('stream')
  @UseGuards(JwtAuthGuard)
  @AllowQueryToken()
  @ApiBearerAuth()
  @ApiQuery({ name: 'access_token', required: false })
  @ApiOkResponse({ description: 'text/event-stream: eventos connected, order-status y heartbeat' })
  stream(@Req() req: AuthenticatedRequest): Observable<MessageEvent> {
    return this.notifications.streamFor(req.user.sub);
  }
}
