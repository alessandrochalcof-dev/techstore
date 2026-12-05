import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiConflictResponse,
  ApiCreatedResponse,
  ApiNotFoundResponse,
  ApiOkResponse,
  ApiTags,
  ApiUnprocessableEntityResponse,
} from '@nestjs/swagger';
import { AuthenticatedRequest, JwtAuthGuard, bearerToken } from '@techstore/auth-nest';
import { CLIENT_PLATFORM_HEADER, clientPlatform } from '@techstore/nest-common';
import { CreateOrderDto, OrderResponseDto } from './dto/order.dto';
import { OrdersService } from './orders.service';

@ApiTags('orders')
@ApiBearerAuth()
@UseGuards(JwtAuthGuard)
@Controller('orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Post()
  @ApiCreatedResponse({ type: OrderResponseDto, description: 'Pedido en PENDING' })
  @ApiConflictResponse({ description: 'Stock insuficiente' })
  @ApiUnprocessableEntityResponse({ description: 'Producto inexistente' })
  create(@Req() req: AuthenticatedRequest, @Body() dto: CreateOrderDto) {
    // El usuario es el `sub` de Keycloak; su token se reenvía a Inventory (gRPC).
    return this.orders.create(
      req.user.sub,
      dto,
      String(req.id),
      bearerToken(req),
      clientPlatform(req.headers[CLIENT_PLATFORM_HEADER]),
    );
  }

  @Get()
  @ApiOkResponse({ type: [OrderResponseDto] })
  list(@Req() req: AuthenticatedRequest) {
    return this.orders.list(req.user.sub);
  }

  @Get(':id')
  @ApiOkResponse({ type: OrderResponseDto })
  @ApiNotFoundResponse({ description: 'No existe o no es del usuario' })
  get(@Req() req: AuthenticatedRequest, @Param('id', ParseUUIDPipe) id: string) {
    return this.orders.get(id, req.user.sub);
  }
}
