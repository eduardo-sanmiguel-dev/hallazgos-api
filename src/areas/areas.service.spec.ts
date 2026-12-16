import { BadRequestException, NotFoundException } from '@nestjs/common';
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
import { Area } from './entities/area.entity.js';
import { AreasService } from './areas.service.js';

describe('AreasService', () => {
  let service: AreasService;
  let areas: RepositoryMock<Area>;
  let plants: jest.Mocked<ManufacturingPlantsService>;
  // Administra las plantas 1 y 2; la 3 es ajena.
  const user = buildUser({
    id: 10,
    manufacturingPlants: [
      buildManufacturingPlant({ id: 1 }),
      buildManufacturingPlant({ id: 2 }),
    ],
  });
  const as = <R>(fn: () => R): Promise<Awaited<R>> =>
    runAsUser(user, fn as () => Promise<Awaited<R>>);
  const qb = () => areas.queryBuilder;

  const stored = (overrides: Partial<Area> = {}) =>
    ({
      id: 4,
      name: 'Almacén',
      isActive: true,
      manufacturingPlant: { id: 1 },
      ...overrides,
    }) as Area;

  beforeEach(async () => {
    const testing = await createServiceTestingModule(AreasService, {
      repositories: [Area],
      providers: [mockProvider(ManufacturingPlantsService)],
    });
    service = testing.service;
    areas = testing.repository(Area);
    plants = testing.get(ManufacturingPlantsService);
    qb().getOne.mockResolvedValue(null);
    areas.save.mockImplementation(async (a) => ({ id: 4, ...a }) as never);
    areas.preload.mockImplementation(async (a) => a as never);
    areas.findOne.mockResolvedValue(stored());
  });

  describe('create', () => {
    const dto = {
      name: ' Almacén ',
      manufacturingPlantId: 1,
      coordinateX: 10,
      coordinateY: 20,
      zoomLevel: 1.5,
    };

    it('guarda el área (nombre sin espacios sobrantes) con sus coordenadas', async () => {
      await as(() => service.create(dto));

      expect(plants.findOne).toHaveBeenCalledWith(1);
      expect(areas.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Almacén',
          coordinateX: 10,
          coordinateY: 20,
          zoomLevel: 1.5,
          manufacturingPlant: { id: 1 },
          createdBy: { id: 10 },
        }),
      );
    });

    it('un nombre de solo espacios responde 400 (antes se guardaba vacío)', async () => {
      await expect(
        as(() => service.create({ ...dto, name: '   ' })),
      ).rejects.toThrow(
        new BadRequestException('El nombre del área es obligatorio'),
      );
    });

    it('un área activa con el mismo nombre en la planta responde 400', async () => {
      qb().getOne.mockResolvedValueOnce(stored());

      await expect(as(() => service.create(dto))).rejects.toThrow(
        new BadRequestException(
          'Ya existe un área activa con ese nombre en la planta seleccionada',
        ),
      );
    });

    it('una inactiva con el mismo nombre pide reactivarla', async () => {
      qb().getOne.mockResolvedValueOnce(null).mockResolvedValueOnce(stored());

      await expect(as(() => service.create(dto))).rejects.toThrow(
        /Ya existe un área inactiva con ese nombre/,
      );
    });
  });

  describe('findAll', () => {
    it('filtra por nombre y planta (activas)', async () => {
      await service.findAll({ name: 'alm', manufacturingPlantId: 1 });

      const { where } = areas.find.mock.calls[0][0] as {
        where: { name: FindOperator<string>; manufacturingPlant: object };
      };
      expect(where.name.value).toBe('%alm%');
      expect(where.manufacturingPlant).toEqual({ isActive: true, id: 1 });
    });

    it('con page y limit responde paginado', async () => {
      areas.findAndCount.mockResolvedValue([[], 0]);

      await expect(
        service.findAll({ page: 1, limit: 5 }),
      ).resolves.toMatchObject({
        count: 0,
      });
    });

    it('ordena en la BD por la columna pedida (vacíos al final) con desempate por id', async () => {
      areas.findAndCount.mockResolvedValue([[], 0]);

      await service.findAll({
        page: 1,
        limit: 5,
        orderBy: 'manufacturingPlant',
        order: 'desc',
      } as never);

      expect(areas.findAndCount.mock.calls[0][0].order).toEqual({
        manufacturingPlant: { name: { direction: 'DESC', nulls: 'LAST' } },
        id: 'DESC',
      });
    });

    it('en petición HTTP filtra solo por las plantas del usuario y proyecta createdBy/updatedBy sin PII', async () => {
      await as(() => service.findAll({}));

      const args = areas.find.mock.calls[0][0] as unknown as {
        where: { manufacturingPlant: { id: FindOperator<number[]> } };
        select: unknown;
      };
      expect(args.where.manufacturingPlant.id.value).toEqual([1, 2]);
      expect(args.select).toMatchObject({
        createdBy: { id: true, name: true },
        updatedBy: { id: true, name: true },
      });
    });

    it('en petición HTTP intersecta el filtro de planta y devuelve vacío para planta ajena', async () => {
      await as(() => service.findAll({ manufacturingPlantId: 2 }));
      const args = areas.find.mock.calls[0][0] as unknown as {
        where: { manufacturingPlant: { id: FindOperator<number[]> } };
      };
      expect(args.where.manufacturingPlant.id.value).toEqual([2]);

      areas.find.mockClear();
      await expect(
        as(() => service.findAll({ manufacturingPlantId: 3 })),
      ).resolves.toEqual([]);
      await expect(
        as(() =>
          service.findAll({ manufacturingPlantId: 3, page: 1, limit: 10 }),
        ),
      ).resolves.toEqual({ data: [], count: 0 });
      expect(areas.find).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('inexistente responde 404', async () => {
      areas.findOne.mockResolvedValue(null);

      await expect(service.findOne(4)).rejects.toThrow(
        new NotFoundException('Área #4 no encontrada'),
      );
    });

    it('inactiva responde 400 (salvo que se pida incluirla)', async () => {
      areas.findOne.mockResolvedValue(stored({ isActive: false }));

      await expect(service.findOne(4)).rejects.toThrow(
        new BadRequestException('El área #4 está inactiva'),
      );
      await expect(service.findOne(4, false)).resolves.toMatchObject({ id: 4 });
    });

    it('en petición HTTP limita por plantas del usuario y responde 404 sin plantas o con área ajena', async () => {
      await expect(
        runAsUser(buildUser({ manufacturingPlants: [] }), () =>
          service.findOne(4),
        ),
      ).rejects.toThrow(new NotFoundException('Área #4 no encontrada'));

      areas.findOne.mockResolvedValue(
        stored({ manufacturingPlant: { id: 3 } as never }),
      );
      await expect(as(() => service.findOne(4))).rejects.toThrow(
        new NotFoundException('Área #4 no encontrada'),
      );
    });
  });

  describe('update', () => {
    it('cambia solo lo enviado y excluye la propia área al validar el nombre', async () => {
      await as(() => service.update(4, { name: ' Bodega ', coordinateX: 0 }));

      expect(areas.preload).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 4,
          name: 'Bodega',
          coordinateX: 0,
          manufacturingPlant: { id: 1 },
          updatedBy: { id: 10 },
        }),
      );
      expect(areas.preload.mock.calls[0][0]).not.toHaveProperty('coordinateY');
      expect(qb().andWhere).toHaveBeenCalledWith('area.id <> :excludeId', {
        excludeId: 4,
      });
    });

    it('sin nombre no valida duplicados', async () => {
      await as(() => service.update(4, { zoomLevel: 2, coordinateY: 3 }));

      expect(qb().getOne).not.toHaveBeenCalled();
      expect(areas.preload.mock.calls[0][0]).toMatchObject({
        zoomLevel: 2,
        coordinateY: 3,
      });
    });
  });

  describe('solo en las plantas del usuario', () => {
    it('crear en una planta ajena responde 404 sin guardar', async () => {
      await expect(
        as(() => service.create({ name: 'X', manufacturingPlantId: 3 })),
      ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
      expect(areas.save).not.toHaveBeenCalled();
    });

    it('editar o desactivar un área de otra planta responde 404', async () => {
      areas.findOne.mockResolvedValue(
        stored({ manufacturingPlant: { id: 3 } as never }),
      );

      for (const call of [
        () => service.update(4, { name: 'X' }),
        () => service.remove(4),
      ]) {
        await expect(as(call)).rejects.toThrow(
          new NotFoundException('Área #4 no encontrada'),
        );
      }
      expect(areas.save).not.toHaveBeenCalled();
    });

    it('mover un área propia a una planta ajena responde 404', async () => {
      await expect(
        as(() => service.update(4, { manufacturingPlantId: 3 })),
      ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
      expect(areas.save).not.toHaveBeenCalled();
    });
  });

  it('remove desactiva el área', async () => {
    areas.save.mockImplementation(async (a) => a as never);

    await expect(as(() => service.remove(4))).resolves.toMatchObject({
      isActive: false,
      updatedBy: { id: 10 },
    });
  });
});
