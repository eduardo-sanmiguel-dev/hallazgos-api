import { IsEmail } from 'class-validator';

/**
 * Antes el correo se leía suelto (`@Body('email')`) y el ValidationPipe no lo
 * revisaba: con `{ "email": null }` o `{}` TypeORM ignoraba la condición,
 * tomaba un usuario activo cualquiera y cancelaba sus restablecimientos
 * pendientes.
 */
export class ForgotPasswordDto {
  @IsEmail()
  email: string;
}
