import {
  ArrayNotEmpty,
  ArrayUnique,
  IsInt,
  IsNotEmpty,
  IsArray,
  IsPositive,
  IsString,
  Matches,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const PNG_DATA_URL = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/;

class EquipmentDto {
  @IsInt()
  @IsPositive()
  quantity: number;

  @IsString()
  observations: string;

  @IsPositive()
  id: number;
}

export class CreateEppDto {
  @IsPositive()
  employeeId: number;

  @IsString()
  @IsNotEmpty()
  @Matches(PNG_DATA_URL, {
    message: 'La firma debe ser una imagen PNG válida en base64.',
  })
  signature: string;

  // Antes se aceptaba una entrega sin equipos (quedaba vacía).
  @IsArray()
  @ArrayNotEmpty()
  @ArrayUnique((equipment: EquipmentDto) => equipment.id)
  @ValidateNested({ each: true })
  @Type(() => EquipmentDto)
  equipments: EquipmentDto[];
}
