import {
  IsLatitude,
  IsLongitude,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsTimeZone,
  IsUrl,
} from 'class-validator';

export class CreateManufacturingPlantDto {
  @IsNotEmpty()
  @IsString()
  name: string;

  // Solo http(s): la UI lo pone en un enlace; otro esquema (p. ej.
  // `javascript:`) sería un XSS al hacer clic. Antes aceptaba también ftp.
  @IsNotEmpty()
  @IsUrl({ protocols: ['http', 'https'] })
  link: string;

  // Antes se validaba como longitud (±180) y aceptaba latitudes imposibles.
  @IsNotEmpty()
  @IsNumber()
  @IsLatitude()
  lat: number;

  @IsNotEmpty()
  @IsNumber()
  @IsLongitude()
  lng: number;

  // Zona horaria IANA de la planta (p. ej. America/Bogota): cómo se muestran
  // sus fechas y dónde empieza su día. Sin ella, America/Mexico_City.
  @IsOptional()
  @IsTimeZone()
  timeZone?: string;
}
