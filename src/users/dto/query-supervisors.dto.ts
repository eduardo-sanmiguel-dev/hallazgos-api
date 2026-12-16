import { IsInt, IsPositive } from 'class-validator';

/**
 * Filtros obligatorios de GET /users/supervisors: planta y zona para listar
 * únicamente los supervisores de esa zona (formulario de nuevo hallazgo).
 */
export class QuerySupervisorsDto {
  @IsInt()
  @IsPositive()
  manufacturingPlantId: number;

  @IsInt()
  @IsPositive()
  zoneId: number;
}
