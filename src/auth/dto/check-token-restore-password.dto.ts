import { IsNotEmpty, IsString } from 'class-validator';

export class CheckTokenRestorePasswordDto {
  // Token del enlace del correo de recuperación.
  @IsNotEmpty()
  @IsString()
  token: string;
}
