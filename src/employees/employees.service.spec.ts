import { ConflictException, NotFoundException } from '@nestjs/common';
import { FindOperator } from 'typeorm';

import {
  buildAdmin,
  buildManufacturingPlant,
  buildUser,
  createServiceTestingModule,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { Genre } from '../genres/entities/genre.entity.js';
import { Zone } from '../zones/entities/zone.entity.js';
import { Employee, EmployeeArea, EmployeePosition } from './entities/index.js';
import { EmployeesService } from './employees.service.js';

describe('EmployeesService', () => {
  let service: EmployeesService;
  let employees: RepositoryMock<Employee>;
  let areas: RepositoryMock<EmployeeArea>;
  let positions: RepositoryMock<EmployeePosition>;
  let genres: RepositoryMock<Genre>;

  const tepotzotlan = buildManufacturingPlant({ id: 1, name: 'Tepotzotlán' });
  const manizales = buildManufacturingPlant({ id: 2, name: 'Manizales' });
  const user = buildUser({ manufacturingPlants: [tepotzotlan, manizales] });
  const as = <R>(fn: () => R): Promise<Awaited<R>> =>
    runAsUser(user, fn as () => Promise<Awaited<R>>);

  const dto = {
    code: 123,
    name: 'Ana Pérez',
    birthdate: new Date('1990-01-01'),
    dateOfAdmission: new Date('2024-01-01'),
    areaId: 4,
    positionId: 5,
    genderId: 6,
    manufacturingPlantsIds: [1],
  };

  beforeEach(async () => {
    const testing = await createServiceTestingModule(EmployeesService, {
      repositories: [Employee, Zone, EmployeeArea, EmployeePosition, Genre],
    });
    service = testing.service;
    employees = testing.repository(Employee);
    areas = testing.repository(EmployeeArea);
    positions = testing.repository(EmployeePosition);
    genres = testing.repository(Genre);

    for (const repo of [areas, positions, genres]) {
      (repo.findOne as jest.Mock).mockImplementation(async ({ where }) => ({
        id: where.id,
      }));
    }
  });

  describe('catálogos', () => {
    it('devuelve áreas, puestos y géneros activos, y las plantas del usuario ordenadas', async () => {
      areas.find.mockResolvedValue([{ id: 1 }] as EmployeeArea[]);

      const catalogs = await as(() => service.findCatalogs());

      expect(catalogs.areas).toEqual([{ id: 1 }]);
      expect(catalogs.manufacturingPlants.map(({ name }) => name)).toEqual([
        'Manizales',
        'Tepotzotlán',
      ]);
      expect(areas.find).toHaveBeenCalledWith({
        where: { isActive: true },
        order: { name: 'ASC' },
      });
      await service.findPositions();
      expect(positions.find).toHaveBeenCalled();
    });

    it('sin sesión no hay plantas', async () => {
      await expect(
        runAsUser(null, () => service.findCatalogs()),
      ).resolves.toMatchObject({ manufacturingPlants: [] });
    });
  });

  describe('create', () => {
    it('una planta que no es del usuario responde 404 sin guardar (antes se descartaba y podía quedar sin plantas)', async () => {
      await expect(
        as(() => service.create({ ...dto, manufacturingPlantsIds: [1, 3] })),
      ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
      expect(employees.save).not.toHaveBeenCalled();
    });

    it('guarda el empleado solo con las plantas del usuario', async () => {
      await as(() => service.create(dto));

      expect(employees.create).toHaveBeenCalledWith(
        expect.objectContaining({
          code: 123,
          area: { id: 4 },
          position: { id: 5 },
          gender: { id: 6 },
          manufacturingPlants: [tepotzotlan],
        }),
      );
      expect(employees.save).toHaveBeenCalled();
    });

    it.each([
      ['área', () => areas, 'Área #4 no encontrada'],
      ['puesto', () => positions, 'Puesto #5 no encontrado'],
      ['género', () => genres, 'Género #6 no encontrado'],
    ])(
      'un %s inexistente responde 404 (antes se guardaba vacío)',
      async (_c, repo, message) => {
        repo().findOne.mockResolvedValue(null);

        await expect(as(() => service.create(dto))).rejects.toThrow(
          new NotFoundException(message),
        );
        expect(employees.save).not.toHaveBeenCalled();
      },
    );

    it('un código repetido responde 409 con un mensaje claro', async () => {
      employees.save.mockRejectedValue({ code: '23505' });

      await expect(as(() => service.create(dto))).rejects.toThrow(
        new ConflictException(
          'Ya existe un colaborador con el código 123. Si no aparece en la lista, puede estar inactivo.',
        ),
      );
    });

    it('otros errores de la base se propagan', async () => {
      const error = new Error('conexión perdida');
      employees.save.mockRejectedValue(error);

      await expect(as(() => service.create(dto))).rejects.toBe(error);
    });
  });

  describe('findAll', () => {
    const findArgs = () =>
      employees.find.mock.calls[0][0] as {
        where: Record<string, unknown>[];
        order: object;
      };
    const plantIds = (where: Record<string, unknown>) =>
      (where.manufacturingPlants as { id: FindOperator<number[]> }).id.value;

    it('sin filtros: activos de las plantas del usuario, por nombre', async () => {
      await as(() => service.findAll({}));

      const { where, order } = findArgs();
      expect(where).toHaveLength(1);
      expect(where[0].isActive).toBe(true);
      expect(plantIds(where[0])).toEqual([1, 2]);
      expect(order).toEqual({ name: 'ASC' });
    });

    it('con una planta propia filtra por ella', async () => {
      await as(() => service.findAll({ manufacturingPlantId: 2 }));

      expect(plantIds(findArgs().where[0])).toEqual([2]);
    });

    it('con una planta ajena no devuelve nada ni consulta (antes listaba esa planta)', async () => {
      await expect(
        as(() => service.findAll({ manufacturingPlantId: 9 })),
      ).resolves.toEqual([]);
      await expect(
        as(() =>
          service.findAll({ manufacturingPlantId: 9, page: 1, limit: 10 }),
        ),
      ).resolves.toEqual({ data: [], count: 0 });
      expect(employees.find).not.toHaveBeenCalled();
      expect(employees.findAndCount).not.toHaveBeenCalled();
    });

    it('paginado ordena por nombre por omisión o por la columna pedida', async () => {
      employees.findAndCount.mockResolvedValue([[], 0]);

      await as(() => service.findAll({ page: 1, limit: 10 }));
      expect(employees.findAndCount.mock.calls[0][0].order).toEqual({
        name: { direction: 'ASC', nulls: 'LAST' },
        id: 'ASC',
      });

      await as(() =>
        service.findAll({
          page: 1,
          limit: 10,
          orderBy: 'dateOfAdmission',
          order: 'desc',
        }),
      );
      expect(employees.findAndCount.mock.calls[1][0].order).toEqual({
        dateOfAdmission: { direction: 'DESC', nulls: 'LAST' },
        id: 'DESC',
      });
    });

    it('filtra puesto, área y género y conserva activos sin includeInactive', async () => {
      await as(() =>
        service.findAll({
          positionId: 5,
          areaId: 4,
          genreId: 6,
          isActive: 'false',
        }),
      );

      expect(findArgs().where[0]).toMatchObject({
        isActive: true,
        position: { id: 5 },
        area: { id: 4 },
        gender: { id: 6 },
      });
    });

    it('sin includeInactive, isActive=false también conserva solo activos', async () => {
      await as(() => service.findAll({ isActive: 'false' }));
      expect(findArgs().where[0].isActive).toBe(true);
    });

    it('un admin con includeInactive ve todos, o filtra por isActive si lo pide', async () => {
      const admin = buildAdmin({ manufacturingPlants: [tepotzotlan] });

      await runAsUser(admin, async () =>
        service.findAll({ includeInactive: 'true' }),
      );
      expect(findArgs().where[0]).not.toHaveProperty('isActive');

      await runAsUser(admin, async () =>
        service.findAll({ includeInactive: 'true', isActive: 'false' }),
      );
      expect(
        (employees.find.mock.lastCall[0] as { where: { isActive: boolean }[] })
          .where[0].isActive,
      ).toBe(false);
    });

    it('isActive "true" e inválido se tratan como activos', async () => {
      await as(() => service.findAll({ isActive: 'true' }));
      await as(() => service.findAll({ isActive: 'x' }));

      expect(
        (employees.find.mock.calls[1][0] as { where: { isActive: boolean }[] })
          .where[0].isActive,
      ).toBe(true);
    });

    it('busca por nombre o por número de empleado', async () => {
      await as(() => service.findAll({ name: ' 12 ' }));

      const [byName, byCode] = findArgs().where as {
        name?: FindOperator<string>;
        code?: FindOperator<string>;
      }[];
      expect(byName.name.value).toBe('%12%');
      expect(byCode.code.getSql('c')).toBe('CAST(c AS TEXT) ILIKE :code');
    });

    it('view=options: solo id, código y nombre, sin relaciones y con los mismos filtros', async () => {
      await as(() =>
        service.findAll({
          manufacturingPlantId: 2,
          name: 'ana',
          view: 'options',
        }),
      );

      const args = employees.find.mock.calls[0][0] as {
        where: Record<string, unknown>[];
        select: unknown;
        order: unknown;
      };
      expect(args.select).toEqual({ id: true, code: true, name: true });
      expect(args).not.toHaveProperty('relations');
      expect(args.order).toEqual({ name: 'ASC', id: 'ASC' });
      expect(args.where).toHaveLength(2);
      expect(plantIds(args.where[0])).toEqual([2]);
      expect(args.where[0].isActive).toBe(true);
    });

    it('view=options con planta ajena tampoco consulta', async () => {
      await expect(
        as(() => service.findAll({ manufacturingPlantId: 9, view: 'options' })),
      ).resolves.toEqual([]);
      expect(employees.find).not.toHaveBeenCalled();
    });

    it('paginado aplica skip/take; limit -1 trae todo', async () => {
      employees.findAndCount.mockResolvedValue([[], 0]);

      await as(() => service.findAll({ page: 3, limit: 10 }));
      await as(() => service.findAll({ page: 1, limit: -1 }));

      expect(employees.findAndCount.mock.calls[0][0]).toMatchObject({
        take: 10,
        skip: 20,
      });
      expect(employees.findAndCount.mock.calls[1][0]).not.toHaveProperty(
        'take',
      );
    });
  });

  describe('findOne y puestos', () => {
    it('un empleado inexistente o inactivo responde 404', async () => {
      await expect(as(() => service.findOne(7))).rejects.toThrow(
        new NotFoundException('Colaborador #7 no encontrado'),
      );
    });

    it('findPositionById responde 404 si no existe', async () => {
      positions.findOne.mockResolvedValue(null);

      await expect(service.findPositionById(5)).rejects.toThrow(
        new NotFoundException('Puesto #5 no encontrado'),
      );
    });

    it('findPositionById devuelve el puesto', async () => {
      await expect(service.findPositionById(5)).resolves.toEqual({ id: 5 });
    });
  });

  describe('update', () => {
    const current = () =>
      ({
        id: 7,
        code: 123,
        name: 'Ana',
        area: { id: 40 },
        position: { id: 50 },
        gender: { id: 60 },
        manufacturingPlants: [manizales],
      }) as unknown as Employee;

    beforeEach(() => {
      employees.findOne.mockResolvedValue(current());
      employees.save.mockImplementation(async (e) => e as never);
    });

    it('cambia solo lo enviado y conserva el resto (antes asignaba cualquier área)', async () => {
      const result = await as(() => service.update(7, { name: 'Ana María' }));

      expect(result).toMatchObject({
        name: 'Ana María',
        code: 123,
        area: { id: 40 },
        position: { id: 50 },
        gender: { id: 60 },
        manufacturingPlants: [manizales],
      });
      expect(areas.findOne).not.toHaveBeenCalled();
      // Sin plantas en la petición no se toca la relación.
      expect(employees.save.mock.calls[0][0]).not.toHaveProperty(
        'manufacturingPlants',
      );
    });

    it('con datos completos reemplaza catálogos y plantas (solo las del usuario)', async () => {
      const result = await as(() => service.update(7, dto));

      expect(result).toMatchObject({
        area: { id: 4 },
        manufacturingPlants: [tepotzotlan],
      });
    });

    describe('colaborador compartido con una planta que el usuario no tiene', () => {
      const onlyTepotzotlan = buildAdmin({
        manufacturingPlants: [tepotzotlan],
      });
      const asTepotzotlan = <R>(fn: () => R): Promise<Awaited<R>> =>
        runAsUser(onlyTepotzotlan, fn as () => Promise<Awaited<R>>);

      beforeEach(() => {
        // findOne de la edición: solo las plantas del usuario (filtro por
        // planta en el join). La lectura completa trae también Manizales.
        employees.findOne
          .mockResolvedValueOnce({
            ...current(),
            manufacturingPlants: [tepotzotlan],
          } as Employee)
          .mockResolvedValueOnce({
            id: 7,
            manufacturingPlants: [tepotzotlan, manizales],
          } as Employee);
      });

      it('editar solo el nombre no le quita la otra planta', async () => {
        const result = await asTepotzotlan(() =>
          service.update(7, { name: 'Ana María' }),
        );

        expect(employees.save.mock.calls[0][0]).not.toHaveProperty(
          'manufacturingPlants',
        );
        expect(result.manufacturingPlants).toEqual([tepotzotlan]);
      });

      it('al cambiar sus plantas conserva la que el usuario no administra', async () => {
        const result = await asTepotzotlan(() =>
          service.update(7, { manufacturingPlantsIds: [1] }),
        );

        expect(employees.findOne).toHaveBeenLastCalledWith({
          where: { id: 7 },
          relations: ['manufacturingPlants'],
          select: { id: true, manufacturingPlants: { id: true } },
        });
        expect(employees.save.mock.calls[0][0]).toMatchObject({
          manufacturingPlants: [manizales, tepotzotlan],
        });
        // La respuesta solo muestra las plantas del usuario.
        expect(result.manufacturingPlants).toEqual([tepotzotlan]);
      });

      it('pedir la planta que no administra responde 404 sin guardar', async () => {
        await expect(
          asTepotzotlan(() =>
            service.update(7, { manufacturingPlantsIds: [1, 2] }),
          ),
        ).rejects.toThrow(new NotFoundException('Planta no encontrada'));
        expect(employees.save).not.toHaveBeenCalled();
      });
    });

    it('un área inexistente responde 404', async () => {
      areas.findOne.mockResolvedValue(null);

      await expect(as(() => service.update(7, { areaId: 99 }))).rejects.toThrow(
        new NotFoundException('Área #99 no encontrada'),
      );
    });

    it('un código repetido responde 409', async () => {
      employees.save.mockRejectedValue({ code: '23505' });

      await expect(
        as(() => service.update(7, { code: 5 })),
      ).rejects.toBeInstanceOf(ConflictException);
    });
  });

  it('remove desactiva al empleado existente', async () => {
    employees.findOne.mockResolvedValue({ id: 7 } as Employee);

    await as(() => service.remove(7));

    expect(employees.save).toHaveBeenCalledWith({ id: 7, isActive: false });
  });

  it('seed solo responde el mensaje de carga', async () => {
    await expect(service.seed()).resolves.toEqual({
      message: 'Carga inicial de colaboradores completada.',
    });
  });
});
