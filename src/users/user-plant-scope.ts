import { ForbiddenException } from '@nestjs/common';

import type { ManufacturingPlant } from '../manufacturing-plants/entities/manufacturing-plant.entity.js';

export const OUTSIDE_PLANTS_MESSAGE =
  'Este usuario también pertenece a plantas que no administras. Solo puede modificarlo un administrador de todas sus plantas.';

/**
 * Para modificar, dar de baja o reactivar a un usuario, quien lo hace debe
 * tener todas sus plantas activas. Compartir una sola no basta: si no, un
 * administrador de una planta podría cambiar la contraseña, el rol o las
 * plantas (o desactivar) a un usuario de otras plantas, incluido un
 * administrador de todas. Las plantas inactivas no cuentan: nadie opera en
 * ellas.
 */
export function assertManagesAllPlants(
  plants: Pick<ManufacturingPlant, 'id' | 'isActive'>[],
  allowedPlantIds: number[],
): void {
  const outside = plants.some(
    (plant) => plant.isActive && !allowedPlantIds.includes(Number(plant.id)),
  );
  if (outside) throw new ForbiddenException(OUTSIDE_PLANTS_MESSAGE);
}
