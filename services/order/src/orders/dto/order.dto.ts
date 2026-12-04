import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsOptional,
  Matches,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Order, OrderStatus } from '../order.entity';

export class CreateOrderItemDto {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  productId: string;

  @ApiProperty({ minimum: 1, maximum: 20, example: 1 })
  @IsInt()
  @Min(1)
  @Max(20)
  quantity: number;
}

export class CreateOrderDto {
  @ApiProperty({ type: [CreateOrderItemDto] })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => CreateOrderItemDto)
  items: CreateOrderItemDto[];

  @ApiPropertyOptional({
    description:
      'Token de pago de prueba (simulado). tok_visa aprueba; tok_chargeDeclined y tok_insufficientFunds rechazan.',
    example: 'tok_visa',
    default: 'tok_visa',
  })
  @IsOptional()
  @Matches(/^tok_[A-Za-z0-9_]{1,40}$/, {
    message: 'paymentToken debe ser un token de prueba tok_*',
  })
  paymentToken?: string;
}

export class OrderItemResponseDto {
  @ApiProperty() productId: string;
  @ApiProperty() productName: string;
  @ApiProperty() quantity: number;
  @ApiProperty() unitPriceCents: number;
}

export class OrderResponseDto {
  @ApiProperty() id: string;
  @ApiProperty({ enum: OrderStatus }) status: OrderStatus;
  @ApiProperty() totalCents: number;
  @ApiProperty({ nullable: true, type: String }) cancelReason: string | null;
  @ApiProperty({ type: [OrderItemResponseDto] }) items: OrderItemResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;

  static from(o: Order): OrderResponseDto {
    return {
      id: o.id,
      status: o.status,
      totalCents: o.totalCents,
      cancelReason: o.cancelReason,
      items: (o.items ?? []).map((i) => ({
        productId: i.productId,
        productName: i.productName,
        quantity: i.quantity,
        unitPriceCents: i.unitPriceCents,
      })),
      createdAt: o.createdAt,
      updatedAt: o.updatedAt,
    };
  }
}
