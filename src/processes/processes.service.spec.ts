import { NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';

import {
  buildManufacturingPlant,
  buildUser,
  createServiceTestingModule,
  mockProvider,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { ManufacturingPlantsService } from '../manufacturing-plants/manufacturing-plants.service.js';
import { Processes } from './entities/processes.entity.js';
import { ProcessesService } from './processes.service.js';

describe('ProcessesService', () => {
  let service: ProcessesService;
  let processes: RepositoryMock<Processes>;
  let plants: jest.Mocked<ManufacturingPlantsService>;
  // Administra las plantas 1 y 2; la 3 es ajena.
  const user = buildUser({
    manufacturingPlants: [
      buildManufacturingPlant({ id: 1 }),
      buildManufacturingPlant({ id: 2 }),
    ],
  });
  const as = <R>(fn: () => R): Promise<Awaited<R>> =>
    runAsUser(user, fn as () => Promise<Awaited<R>>);

  const stored = () =>
    ({
      id: 3,
      name: 'Producción',
      isActive: true,
      manufacturingPlant: { id: 1, name: 'Tepotzotlán' },
    }) as unknown as Processes;

  beforeEach(async () => {
    const testing = await createServiceTestingModule(ProcessesService, {
      repositories: [Processes],
      providers: [mockProvider(ManufacturingPlantsService)],
    });
    service = testing.service;
    processes = testing.repository(Processes);
    plants = testing.get(ManufacturingPlantsService);
    plants.findOne.mockImplementation(async (id) => ({ id }) as never);
    processes.findOne.mockResolvedValue(stored());
    processes.preload.mockImplementation(async (p) => p as never);
  });

  it('create guarda el proceso con su planta validada', async () => {
    await as(() =>
      service.create({ name: 'Calidad', manufacturingPlantId: 1 }),
    );

    expect(plants.findOne).toHaveBeenCalledWith(1);
    expect(processes.save).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Calidad',
        manufacturingPlant: { id: 1 },
      }),
    );
  });

  describe('findAll', () => {
    const where = () =>
      processes.find.mock.calls[0][0].where as Record<string, unknown> & {
        manufacturingPlant: { id?: FindOperator<number[]> };
      };

    it('sin filtros: activos de plantas activas', async () => {
      await service.findAll({} as never);

      expect(where()).toEqual({
        isActive: true,
        manufacturingPlant: { isActive: true },
      });
    });

    it('por planta y nombre', async () => {
      await service.findAll({ manufacturingPlantId: 2, name: 'cal' } as never);

      expect(where().manufacturingPlant.id.value).toEqual([2]);
      expect((where().name as FindOperator<string>).value).toBe('%cal%');
    });

    it('por nombres de planta', async () => {
      plants.findIdsByNamesOrFail.mockResolvedValue([1, 2]);

      await service.findAll({ manufacturingPlantNames: ['A', 'B'] } as never);

      expect(where().manufacturingPlant.id.value).toEqual([1, 2]);
    });

    it('paginado si se pide', async () => {
      processes.findAndCount.mockResolvedValue([[], 0]);

      await expect(
        service.findAll({ page: 1, limit: 5 } as never),
      ).resolves.toMatchObject({ count: 0 });
    });

    it('ordena en la BD por la columna pedida (vacíos al final) con desempate por id', async () => {
      processes.findAndCount.mockResolvedValue([[], 0]);

      await service.findAll({
        page: 1,
        limit: 5,
        orderBy: 'name',
        order: 'desc',
      } as never);

      expect(processes.findAndCount.mock.calls[0][0].order).toEqual({
        name: { direction: 'DESC', nulls: 'LAST' },
        id: 'DESC',
      });
    });

    it('en petición HTTP filtra solo por las plantas del usuario y devuelve vacío para planta ajena', async () => {
      await as(() => service.findAll({} as never));
      expect(where().manufacturingPlant.id.value).toEqual([1, 2]);

      processes.find.mockClear();
      await as(() => service.findAll({ manufacturingPlantId: 1 } as never));
      expect(where().manufacturingPlant.id.value).toEqual([1]);

      processes.find.mockClear();
      await expect(
        as(() => service.findAll({ manufacturingPlantId: 3 } as never)),
      ).resolves.toEqual([]);
      await expect(
        as(() =>
          service.findAll({
            manufacturingPlantId: 3,
            page: 1,
            limit: 10,
          } as never),
        ),
      ).resolves.toEqual({ data: [], count: 0 });
      expect(processes.find).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('inexistente responde 404 (antes el mensaje decía "Planta")', async () => {
      processes.findOne.mockResolvedValue(null);

      await expect(service.findOne(3)).rejects.toThrow(
        new NotFoundException('Proceso #3 no encontrado'),
      );
    });

    it('con isActive=false incluye inactivos', async () => {
      await service.findOne(3, false);

      expect(processes.findOne.mock.calls[0][0].where).toEqual({
        id: 3,
        manufacturingPlant: { isActive: true },
      });
    });

    it('en petición HTTP limita por plantas del usuario y responde 404 sin plantas o con proceso ajeno', async () => {
      await expect(
        runAsUser(buildUser({ manufacturingPlants: [] }), () =>
          service.findOne(3),
        ),
      ).rejects.toThrow(new NotFoundException('Proceso #3 no encontrado'));

      processes.findOne.mockResolvedValue({
        ...stored(),
        manufacturingPlant: { id: 3 },
      } as Processes);
      await expect(as(() => service.findOne(3))).rejects.toThrow(
        new NotFoundException('Proceso #3 no encontrado'),
      );
    });
  });

  describe('findAllByManufacturingPlantNames', () => {
    it('busca todos los "Planta - Proceso" en una consulta (aunque tengan guiones)', async () => {
      processes.find.mockResolvedValue([
        {
          ...stored(),
          name: 'Producción - Turno 1',
          manufacturingPlant: { name: 'Tepotzotlán' },
        },
      ] as never);

      await expect(
        service.findAllByManufacturingPlantNames([
          'Tepotzotlán - Producción - Turno 1',
          'Manizales - No existe',
        ]),
      ).resolves.toEqual([
        expect.not.objectContaining({ manufacturingPlant: expect.anything() }),
      ]);
      expect(processes.find).toHaveBeenCalledTimes(1);
      expect(processes.find.mock.calls[0][0].where).toEqual([
        {
          name: 'Producción - Turno 1',
          isActive: true,
          manufacturingPlant: { name: 'Tepotzotlán', isActive: true },
        },
        {
          name: 'No existe',
          isActive: true,
          manufacturingPlant: { name: 'Manizales', isActive: true },
        },
      ]);
    });

    it('sin nombres devuelve vacío (antes respondía 500 con undefined)', async () => {
      await expect(
        service.findAllByManufacturingPlantNames(undefined),
      ).resolves.toEqual([]);
    });
  });

  describe('update', () => {
    it('sin planta conserva la actual (antes tomaba cualquier planta)', async () => {
      await as(() => service.update(3, { name: 'Producción 2' }));

      expect(plants.findOne).not.toHaveBeenCalled();
      expect(processes.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 3,
          name: 'Producción 2',
          manufacturingPlant: { id: 1, name: 'Tepotzotlán' },
        }),
      );
    });

    it('con planta la valida', async () => {
      await as(() => service.update(3, { manufacturingPlantId: 2 }));

      expect(plants.findOne).toHaveBeenCalledWith(2);
    });
  });

  describe('solo en las plantas del usuario', () => {
    it('crear en una planta ajena responde 404 sin guardar', async () => {
      await expect(
        as(() => service.create({ name: 'X', manufacturingPlantId: 3 })),
      ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
      expect(processes.save).not.toHaveBeenCalled();
    });

    it('editar o desactivar un proceso de otra planta responde 404', async () => {
      processes.findOne.mockResolvedValue({
        ...stored(),
        manufacturingPlant: { id: 3 },
      } as Processes);

      for (const call of [
        () => service.update(3, { name: 'X' }),
        () => service.remove(3),
      ]) {
        await expect(as(call)).rejects.toThrow(
          new NotFoundException('Proceso #3 no encontrado'),
        );
      }
      expect(processes.save).not.toHaveBeenCalled();
      expect(processes.update).not.toHaveBeenCalled();
    });

    it('mover un proceso propio a una planta ajena responde 404', async () => {
      await expect(
        as(() => service.update(3, { manufacturingPlantId: 3 })),
      ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
      expect(processes.save).not.toHaveBeenCalled();
    });
  });

  it('remove desactiva y devuelve el proceso', async () => {
    await as(() => service.remove(3));

    expect(processes.update).toHaveBeenCalledWith(3, { isActive: false });
  });
});
