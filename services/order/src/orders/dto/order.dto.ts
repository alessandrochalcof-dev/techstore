import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Matches,
  IsUUID,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { Order, OrderStatus, ShippingAddress } from '../order.entity';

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

export class ShippingAddressDto implements ShippingAddress {
  @ApiProperty({ example: 'Ana Pérez' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  fullName: string;

  @ApiProperty({ example: 'Av. Túpac Amaru 210' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  line1: string;

  @ApiProperty({ example: 'Lima' })
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  city: string;

  @ApiProperty({ example: '+51 987654321' })
  @Matches(/^\+?[0-9 ]{7,20}$/, { message: 'phone debe tener entre 7 y 20 dígitos' })
  phone: string;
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

  @ApiPropertyOptional({ type: ShippingAddressDto })
  @IsOptional()
  @ValidateNested()
  @Type(() => ShippingAddressDto)
  shippingAddress?: ShippingAddressDto;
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
  @ApiProperty({ nullable: true, type: ShippingAddressDto })
  shippingAddress: ShippingAddress | null;
  @ApiProperty({ type: [OrderItemResponseDto] }) items: OrderItemResponseDto[];
  @ApiProperty() createdAt: Date;
  @ApiProperty() updatedAt: Date;

  static from(o: Order): OrderResponseDto {
    return {
      id: o.id,
      status: o.status,
      totalCents: o.totalCents,
      cancelReason: o.cancelReason,
      shippingAddress: o.shippingAddress ?? null,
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
