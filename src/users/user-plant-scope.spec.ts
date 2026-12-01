import { ForbiddenException } from '@nestjs/common';

import { buildManufacturingPlant } from '../../test/utils/index.js';
import {
  assertManagesAllPlants,
  OUTSIDE_PLANTS_MESSAGE,
} from './user-plant-scope.js';

describe('assertManagesAllPlants', () => {
  const plant = (id: number, isActive = true) =>
    buildManufacturingPlant({ id, isActive });

  it('pasa si todas las plantas activas están dentro de las permitidas', () => {
    expect(() =>
      assertManagesAllPlants([plant(1), plant(3)], [1, 2, 3]),
    ).not.toThrow();
  });

  it('rechaza con 403 si alguna planta activa queda fuera, aunque comparta otra', () => {
    expect(() => assertManagesAllPlants([plant(1), plant(2)], [1])).toThrow(
      new ForbiddenException(OUTSIDE_PLANTS_MESSAGE),
    );
  });

  it('ignora las plantas inactivas', () => {
    expect(() =>
      assertManagesAllPlants([plant(1), plant(2, false)], [1]),
    ).not.toThrow();
  });

  it('compara ids que llegan como texto desde la base', () => {
    const fromDb = { id: '1' as unknown as number, isActive: true };

    expect(() => assertManagesAllPlants([fromDb], [1])).not.toThrow();
  });
});
