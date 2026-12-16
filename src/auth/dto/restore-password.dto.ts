import { IsEmail, IsNotEmpty, IsString, MinLength } from 'class-validator';

export class RestorePasswordDto {
  @IsEmail()
  email: string;

  @IsNotEmpty()
  @IsString()
  @MinLength(8)
  password: string;

  // Token del enlace del correo de recuperación.
  @IsString()
  @IsNotEmpty()
  token: string;
}
