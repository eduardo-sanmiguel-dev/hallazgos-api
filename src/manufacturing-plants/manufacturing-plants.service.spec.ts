import { NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';

import {
  buildAdmin,
  buildManufacturingPlant,
  createServiceTestingModule,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { ManufacturingPlant } from './entities/manufacturing-plant.entity.js';
import { ManufacturingPlantsService } from './manufacturing-plants.service.js';
import { User } from '../users/entities/user.entity.js';

// Administrador asignado a la planta 1; la 2 es ajena.
const admin = buildAdmin({
  id: 10,
  manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
});
const asAdmin = <R>(fn: () => R): Promise<Awaited<R>> =>
  runAsUser(admin, fn as () => Promise<Awaited<R>>);

describe('ManufacturingPlantsService.findIdsByNamesOrFail', () => {
  let service: ManufacturingPlantsService;
  let plants: RepositoryMock<ManufacturingPlant>;

  beforeEach(async () => {
    const testing = await createServiceTestingModule(
      ManufacturingPlantsService,
      { repositories: [ManufacturingPlant] },
    );
    service = testing.service;
    plants = testing.repository(ManufacturingPlant);
  });

  it('resuelve todos los nombres en una sola consulta, en el orden pedido', async () => {
    plants.find.mockResolvedValue([
      buildManufacturingPlant({ id: 2, name: 'Manizales' }),
      buildManufacturingPlant({ id: 1, name: 'Tepotzotlán' }),
    ]);

    await expect(
      service.findIdsByNamesOrFail(['Tepotzotlán', 'Manizales']),
    ).resolves.toEqual([1, 2]);
    expect(plants.find).toHaveBeenCalledTimes(1);
  });

  it('lanza el mismo 404 que findOneByName si falta una planta', async () => {
    plants.find.mockResolvedValue([
      buildManufacturingPlant({ id: 1, name: 'Tepotzotlán' }),
    ]);

    await expect(
      service.findIdsByNamesOrFail(['Tepotzotlán', 'No existe']),
    ).rejects.toThrow(
      new NotFoundException('Planta con nombre No existe no encontrada'),
    );
  });
});

describe('ManufacturingPlantsService', () => {
  let service: ManufacturingPlantsService;
  let plants: RepositoryMock<ManufacturingPlant>;

  beforeEach(async () => {
    const testing = await createServiceTestingModule(
      ManufacturingPlantsService,
      { repositories: [ManufacturingPlant] },
    );
    service = testing.service;
    plants = testing.repository(ManufacturingPlant);
  });

  it('create guarda la planta y asigna a quien la crea, en una transacción', async () => {
    const dto = { name: 'Nueva', link: 'https://x.test', lat: 19, lng: -99 };
    const relation = { of: jest.fn(), add: jest.fn() };
    relation.of.mockReturnValue(relation);
    const queryBuilder = { relation: jest.fn().mockReturnValue(relation) };
    const manager = {
      create: jest.fn((_entity, values) => ({ ...values })),
      save: jest.fn(async (row) => ({ id: 9, ...row })),
      createQueryBuilder: jest.fn().mockReturnValue(queryBuilder),
    };
    Object.assign(plants, {
      manager: { transaction: jest.fn(async (work) => work(manager)) },
    });

    await expect(asAdmin(() => service.create(dto))).resolves.toEqual({
      id: 9,
      ...dto,
    });

    expect(manager.create).toHaveBeenCalledWith(ManufacturingPlant, dto);
    expect(queryBuilder.relation).toHaveBeenCalledWith(
      User,
      'manufacturingPlants',
    );
    expect(relation.of).toHaveBeenCalledWith(10);
    expect(relation.add).toHaveBeenCalledWith(9);
  });

  describe('findAll', () => {
    it('filtra activas por nombre, más recientes primero', async () => {
      await service.findAll({ name: 'tepo' });

      const { where, order } = plants.find.mock.calls[0][0] as {
        where: { isActive: boolean; name: FindOperator<string> };
        order: object;
      };
      expect(where.isActive).toBe(true);
      expect(where.name.value).toBe('%tepo%');
      expect(order).toEqual({ id: 'DESC' });
    });

    it('ordena en la BD por la columna pedida (vacíos al final) con desempate por id', async () => {
      plants.findAndCount.mockResolvedValue([[], 0]);

      await service.findAll({
        page: 1,
        limit: 5,
        orderBy: 'lat',
        order: 'desc',
      } as never);

      expect(plants.findAndCount.mock.calls[0][0].order).toEqual({
        lat: { direction: 'DESC', nulls: 'LAST' },
        id: 'DESC',
      });
    });

    it('con page y limit responde paginado', async () => {
      plants.findAndCount.mockResolvedValue([[], 0]);

      await expect(
        service.findAll({ name: undefined, page: 1, limit: 10 }),
      ).resolves.toMatchObject({ count: 0 });
    });
  });

  describe('findOne', () => {
    it('por defecto solo activas; con isActive=false incluye inactivas', async () => {
      plants.findOne.mockResolvedValue(buildManufacturingPlant({ id: 1 }));

      await service.findOne(1);
      await service.findOne(1, false);

      expect(plants.findOne.mock.calls[0][0].where).toEqual({
        id: 1,
        isActive: true,
      });
      expect(plants.findOne.mock.calls[1][0].where).toEqual({ id: 1 });
    });

    it('inexistente responde 404', async () => {
      await expect(service.findOne(1)).rejects.toThrow(
        new NotFoundException('Planta #1 no encontrada'),
      );
    });

    it('findOneByName responde 404 si no existe', async () => {
      await expect(service.findOneByName('X')).rejects.toThrow(
        new NotFoundException('Planta con nombre X no encontrada'),
      );
      plants.findOne.mockResolvedValue(buildManufacturingPlant({ id: 2 }));
      await expect(service.findOneByName('Y')).resolves.toMatchObject({
        id: 2,
      });
    });
  });

  it('update valida que exista y guarda los cambios', async () => {
    plants.findOne.mockResolvedValue(buildManufacturingPlant({ id: 1 }));
    plants.preload.mockImplementation(async (row) => row as never);

    await asAdmin(() => service.update(1, { name: 'Renombrada' }));

    expect(plants.save).toHaveBeenCalledWith({ id: 1, name: 'Renombrada' });
  });

  it('remove desactiva la planta y la devuelve', async () => {
    plants.findOne
      .mockResolvedValueOnce(buildManufacturingPlant({ id: 1 }))
      .mockResolvedValueOnce(
        buildManufacturingPlant({ id: 1, isActive: false }),
      );

    await expect(asAdmin(() => service.remove(1))).resolves.toMatchObject({
      isActive: false,
    });
    expect(plants.update).toHaveBeenCalledWith(1, { isActive: false });
  });

  it('editar o desactivar una planta a la que no está asignado responde 404', async () => {
    plants.findOne.mockResolvedValue(buildManufacturingPlant({ id: 2 }));

    for (const call of [
      () => service.update(2, { name: 'X' }),
      () => service.remove(2),
    ]) {
      await expect(asAdmin(call)).rejects.toThrow(
        new NotFoundException('Planta #2 no encontrada'),
      );
    }
    expect(plants.save).not.toHaveBeenCalled();
    expect(plants.update).not.toHaveBeenCalled();
  });

  it('getColombianPlantsIds devuelve los ids de plantas activas de Colombia', async () => {
    plants.find.mockResolvedValue([
      buildManufacturingPlant({ id: 2 }),
      buildManufacturingPlant({ id: 5 }),
    ]);

    await expect(service.getColombianPlantsIds()).resolves.toEqual([2, 5]);
    expect(plants.find).toHaveBeenCalledWith({
      where: { country: { name: 'Colombia' }, isActive: true },
    });
  });
});
