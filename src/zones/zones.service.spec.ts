import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { FindOperator } from 'typeorm';

import {
  buildManufacturingPlant,
  buildUser,
  createServiceTestingModule,
  mockProvider,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { AreasService } from '../areas/areas.service.js';
import { ManufacturingPlantsService } from '../manufacturing-plants/manufacturing-plants.service.js';
import { Zone } from './entities/zone.entity.js';
import { ZonesService } from './zones.service.js';

describe('ZonesService', () => {
  let service: ZonesService;
  let zones: RepositoryMock<Zone>;
  let plants: jest.Mocked<ManufacturingPlantsService>;
  let areas: jest.Mocked<AreasService>;
  // Administra Tepotzotlán (1) y Manizales (2); la planta 3 es ajena.
  const user = buildUser({
    id: 10,
    manufacturingPlants: [
      buildManufacturingPlant({ id: 1 }),
      buildManufacturingPlant({ id: 2 }),
    ],
  });
  const as = <R>(fn: () => R): Promise<Awaited<R>> =>
    runAsUser(user, fn as () => Promise<Awaited<R>>);

  const stored = () =>
    ({
      id: 7,
      name: 'Pasillo',
      isActive: true,
      manufacturingPlant: { id: 1, name: 'Tepotzotlán' },
      area: { id: 4, name: 'Almacén' },
    }) as unknown as Zone;

  beforeEach(async () => {
    const testing = await createServiceTestingModule(ZonesService, {
      repositories: [Zone],
      providers: [
        mockProvider(ManufacturingPlantsService),
        mockProvider(AreasService),
      ],
    });
    service = testing.service;
    zones = testing.repository(Zone);
    plants = testing.get(ManufacturingPlantsService);
    areas = testing.get(AreasService);

    plants.findOne.mockImplementation(async (id) => ({ id }) as never);
    areas.findOne.mockImplementation(
      async (id) => ({ id, manufacturingPlant: { id: 1 } }) as never,
    );
    zones.findOne.mockResolvedValue(stored());
    zones.save.mockImplementation(async (z) => ({ id: 7, ...z }) as never);
    zones.preload.mockImplementation(async (z) => z as never);
  });

  describe('create', () => {
    it('guarda la zona con planta y área validadas', async () => {
      await as(() =>
        service.create({ name: 'Pasillo', manufacturingPlantId: 1, areaId: 4 }),
      );

      expect(zones.create).toHaveBeenCalledWith(
        expect.objectContaining({
          name: 'Pasillo',
          manufacturingPlant: { id: 1 },
          area: { id: 4, manufacturingPlant: { id: 1 } },
          createdBy: { id: 10 },
        }),
      );
    });

    it('sin área la guarda sin área', async () => {
      await as(() =>
        service.create({ name: 'Patio', manufacturingPlantId: 1 }),
      );

      expect(areas.findOne).not.toHaveBeenCalled();
      expect(zones.create.mock.calls[0][0]).toMatchObject({ area: null });
    });

    it('un nombre repetido en la planta responde 409', async () => {
      zones.save.mockRejectedValue({ code: '23505' });

      await expect(
        as(() => service.create({ name: 'Pasillo', manufacturingPlantId: 1 })),
      ).rejects.toThrow(
        new ConflictException(
          'Ya existe una zona con ese nombre en la planta seleccionada',
        ),
      );
    });

    it('otros errores se propagan', async () => {
      const error = new Error('conexión');
      zones.save.mockRejectedValue(error);

      await expect(
        as(() => service.create({ name: 'Pasillo', manufacturingPlantId: 1 })),
      ).rejects.toBe(error);
    });
  });

  describe('findAll', () => {
    const where = () =>
      zones.find.mock.calls[0][0].where as Record<string, unknown> & {
        manufacturingPlant: { id?: FindOperator<number[]> };
      };

    it('sin filtros: zonas activas de plantas activas', async () => {
      await service.findAll({} as never);

      expect(where()).toEqual({
        isActive: true,
        manufacturingPlant: { isActive: true },
      });
    });

    it('por planta, nombre, solo con área o con un área', async () => {
      await service.findAll({
        manufacturingPlantId: 1,
        name: 'pas',
        areaId: 4,
      } as never);

      expect(where().manufacturingPlant.id.value).toEqual([1]);
      expect((where().name as FindOperator<string>).value).toBe('%pas%');
      expect(where().area).toEqual({ isActive: true, id: 4 });
    });

    it('withArea exige que tenga un área activa', async () => {
      await service.findAll({ withArea: true } as never);

      expect(where().area).toEqual({ isActive: true });
    });

    it('por nombres de planta resuelve sus ids en una consulta', async () => {
      plants.findIdsByNamesOrFail.mockResolvedValue([1, 2]);

      await service.findAll({
        manufacturingPlantNames: ['Tepotzotlán', 'Manizales'],
      } as never);

      expect(where().manufacturingPlant.id.value).toEqual([1, 2]);
    });

    it('view=options: id y nombre con planta y área, sin quién la creó, mismos filtros', async () => {
      await service.findAll({
        manufacturingPlantId: 1,
        withArea: true,
        view: 'options',
      } as never);

      const args = zones.find.mock.calls[0][0] as {
        relations: string[];
        select: unknown;
        order: unknown;
      };
      expect(args.relations).toEqual(['manufacturingPlant', 'area']);
      expect(args.select).toEqual({
        id: true,
        name: true,
        manufacturingPlant: { id: true, name: true },
        area: { id: true, name: true },
      });
      expect(args.order).toEqual({ id: 'DESC' });
      expect(where().manufacturingPlant.id.value).toEqual([1]);
      expect(where().area).toEqual({ isActive: true });
    });

    it('view=options no se pagina aunque lleguen page y limit', async () => {
      await service.findAll({ page: 1, limit: 10, view: 'options' } as never);

      expect(zones.find).toHaveBeenCalled();
      expect(zones.findAndCount).not.toHaveBeenCalled();
    });

    it('ordena en la BD por la columna pedida (vacíos al final) con desempate por id', async () => {
      zones.findAndCount.mockResolvedValue([[], 0]);

      await service.findAll({
        page: 1,
        limit: 5,
        orderBy: 'area',
        order: 'desc',
      } as never);

      expect(zones.findAndCount.mock.calls[0][0].order).toEqual({
        area: { name: { direction: 'DESC', nulls: 'LAST' } },
        id: 'DESC',
      });
    });

    it('con page y limit responde paginado', async () => {
      zones.findAndCount.mockResolvedValue([[], 0]);

      await expect(
        service.findAll({ page: 1, limit: 10 } as never),
      ).resolves.toMatchObject({ count: 0 });
    });

    it('en petición HTTP filtra solo por las plantas del usuario y proyecta createdBy/updatedBy sin PII', async () => {
      await as(() => service.findAll({} as never));

      const args = zones.find.mock.calls[0][0];
      expect(where().manufacturingPlant.id.value).toEqual([1, 2]);
      expect(args.select).toMatchObject({
        createdBy: { id: true, name: true },
        updatedBy: { id: true, name: true },
      });
    });

    it('en petición HTTP intersecta el filtro de planta y devuelve vacío para planta ajena', async () => {
      await as(() => service.findAll({ manufacturingPlantId: 1 } as never));
      expect(where().manufacturingPlant.id.value).toEqual([1]);

      zones.find.mockClear();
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
      await expect(
        as(() =>
          service.findAll({
            manufacturingPlantId: 3,
            page: 1,
            limit: 10,
            view: 'options',
          } as never),
        ),
      ).resolves.toEqual([]);
      expect(zones.find).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('inexistente responde 404 (antes el mensaje decía "Planta")', async () => {
      zones.findOne.mockResolvedValue(null);

      await expect(service.findOne(7)).rejects.toThrow(
        new NotFoundException('Zona #7 no encontrada'),
      );
    });

    it('con isActive=false incluye zonas inactivas', async () => {
      await service.findOne(7, false);

      expect(zones.findOne.mock.calls[0][0].where).toEqual({
        id: 7,
        manufacturingPlant: { isActive: true },
      });
    });

    it('en petición HTTP limita por plantas del usuario y responde 404 si no tiene plantas o la zona es ajena', async () => {
      await expect(
        runAsUser(buildUser({ manufacturingPlants: [] }), () =>
          service.findOne(7),
        ),
      ).rejects.toThrow(new NotFoundException('Zona #7 no encontrada'));

      zones.findOne.mockResolvedValue({
        ...stored(),
        manufacturingPlant: { id: 3 },
      } as Zone);
      await expect(as(() => service.findOne(7))).rejects.toThrow(
        new NotFoundException('Zona #7 no encontrada'),
      );
    });
  });

  it('findAllByManufacturingPlantNames busca todas en una consulta (antes, dos por zona)', async () => {
    const plant = { name: 'Tepotzotlán' };
    zones.find.mockResolvedValue([
      { id: 2, name: 'Comedor', manufacturingPlant: plant },
      { id: 1, name: 'Pasillo - Norte', manufacturingPlant: plant },
    ] as Zone[]);

    await expect(
      service.findAllByManufacturingPlantNames([
        'Tepotzotlán - Pasillo - Norte',
        'Manizales - No existe',
        'Tepotzotlán - Comedor',
      ]),
    ).resolves.toEqual([
      { id: 1, name: 'Pasillo - Norte' },
      { id: 2, name: 'Comedor' },
    ]);
    expect(zones.find).toHaveBeenCalledTimes(1);
    expect(zones.find.mock.calls[0][0]).toEqual({
      where: [
        {
          name: 'Pasillo - Norte',
          isActive: true,
          manufacturingPlant: { name: 'Tepotzotlán', isActive: true },
        },
        {
          name: 'No existe',
          isActive: true,
          manufacturingPlant: { name: 'Manizales', isActive: true },
        },
        {
          name: 'Comedor',
          isActive: true,
          manufacturingPlant: { name: 'Tepotzotlán', isActive: true },
        },
      ],
      relations: { manufacturingPlant: true },
    });
    await expect(service.findAllByManufacturingPlantNames([])).resolves.toEqual(
      [],
    );
    expect(zones.find).toHaveBeenCalledTimes(1);
  });

  describe('update', () => {
    it('sin planta ni área conserva las actuales (antes tomaba cualquier planta y quitaba el área)', async () => {
      await as(() => service.update(7, { name: 'Pasillo norte' }));

      expect(plants.findOne).not.toHaveBeenCalled();
      expect(zones.preload).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 7,
          name: 'Pasillo norte',
          manufacturingPlant: { id: 1, name: 'Tepotzotlán' },
          area: { id: 4, name: 'Almacén' },
          updatedBy: { id: 10 },
        }),
      );
    });

    it('areaId null quita el área (como lo manda el UI)', async () => {
      await as(() =>
        service.update(7, { manufacturingPlantId: 2, areaId: null }),
      );

      expect(zones.preload.mock.calls[0][0]).toMatchObject({
        manufacturingPlant: { id: 2 },
        area: null,
      });
    });

    it('con otra área la valida', async () => {
      await as(() => service.update(7, { areaId: 5 }));

      expect(areas.findOne).toHaveBeenCalledWith(5);
    });

    it('un nombre repetido responde 409 y otros errores se propagan', async () => {
      zones.save.mockRejectedValueOnce({ code: '23505' });
      await expect(
        as(() => service.update(7, { name: 'X' })),
      ).rejects.toBeInstanceOf(ConflictException);

      const error = new Error('conexión');
      zones.save.mockRejectedValueOnce(error);
      await expect(as(() => service.update(7, { name: 'X' }))).rejects.toBe(
        error,
      );
    });
  });

  describe('solo en las plantas del usuario', () => {
    it('crear en una planta ajena responde 404 sin guardar', async () => {
      await expect(
        as(() => service.create({ name: 'X', manufacturingPlantId: 3 })),
      ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
      expect(zones.save).not.toHaveBeenCalled();
    });

    it('editar o desactivar una zona de otra planta responde 404', async () => {
      zones.findOne.mockResolvedValue({
        ...stored(),
        manufacturingPlant: { id: 3 },
      } as Zone);

      for (const call of [
        () => service.update(7, { name: 'X' }),
        () => service.remove(7),
      ]) {
        await expect(as(call)).rejects.toThrow(
          new NotFoundException('Zona #7 no encontrada'),
        );
      }
      expect(zones.save).not.toHaveBeenCalled();
    });

    it('mover una zona propia a una planta ajena responde 404', async () => {
      await expect(
        as(() => service.update(7, { manufacturingPlantId: 3 })),
      ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
      expect(zones.save).not.toHaveBeenCalled();
    });

    it('el área debe ser de la planta de la zona', async () => {
      areas.findOne.mockResolvedValue({
        id: 5,
        manufacturingPlant: { id: 2 },
      } as never);

      for (const call of [
        () => service.create({ name: 'X', manufacturingPlantId: 1, areaId: 5 }),
        () => service.update(7, { areaId: 5 }),
      ]) {
        await expect(as(call)).rejects.toThrow(
          new BadRequestException(
            'El área no pertenece a la planta de la zona.',
          ),
        );
      }
      expect(zones.save).not.toHaveBeenCalled();
    });
  });

  it('remove desactiva la zona', async () => {
    zones.save.mockImplementation(async (z) => z as never);

    await expect(as(() => service.remove(7))).resolves.toMatchObject({
      isActive: false,
      updatedBy: { id: 10 },
    });
  });
});
