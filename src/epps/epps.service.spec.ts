import { NotFoundException } from '@nestjs/common';
import { Brackets, FindOperator } from 'typeorm';

import {
  buildManufacturingPlant,
  buildUser,
  createServiceTestingModule,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { Employee } from '../employees/entities/index.js';
import { Equipment } from '../equipments/entities/index.js';
import { Epp, EppEquipment } from './entities/index.js';
import { EppsService } from './epps.service.js';

const operand = (value: unknown) => (value as FindOperator<unknown>).value;
const DAY = 24 * 60 * 60 * 1000;

describe('EppsService', () => {
  let service: EppsService;
  let employees: RepositoryMock<Employee>;
  let epps: RepositoryMock<Epp>;
  let eppEquipments: RepositoryMock<EppEquipment>;
  let equipments: RepositoryMock<Equipment>;

  const user = buildUser({
    id: 10,
    manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
  });
  const as = <T>(fn: () => Promise<T>) => runAsUser(user, fn);

  /** Entrega (EPP) con sus renglones de equipo. */
  const buildEpp = (
    overrides: Partial<Epp> = {},
    items: Partial<EppEquipment>[] = [{ id: 1, isActive: true }],
  ) =>
    ({
      id: 50,
      isActive: true,
      signature: 'data:image/png;base64,AAAA',
      equipments: items.map((item) => ({
        equipment: { manufacturingPlant: { id: 1 } },
        ...item,
      })),
      ...overrides,
    }) as Epp;

  beforeEach(async () => {
    const testing = await createServiceTestingModule(EppsService, {
      repositories: [Epp, Employee, EppEquipment, Equipment],
    });
    service = testing.service;
    employees = testing.repository(Employee);
    epps = testing.repository(Epp);
    eppEquipments = testing.repository(EppEquipment);
    equipments = testing.repository(Equipment);
    Object.assign(epps, {
      manager: {
        transaction: jest.fn(async (callback) =>
          callback({
            getRepository: (entity) =>
              new Map<unknown, unknown>([
                [Employee, employees],
                [Equipment, equipments],
                [Epp, epps],
                [EppEquipment, eppEquipments],
              ]).get(entity),
          }),
        ),
      },
    });
  });

  describe('assertEmployeeInUserPlants', () => {
    it('pasa si el empleado es de una planta del usuario', async () => {
      employees.exists.mockResolvedValue(true);

      await expect(
        as(() => service.assertEmployeeInUserPlants(7)),
      ).resolves.toBeUndefined();
      const [{ where }] = employees.exists.mock.calls[0] as [
        { where: { id: number; manufacturingPlants: { id: unknown } } },
      ];
      expect(where.id).toBe(7);
      expect(operand(where.manufacturingPlants.id)).toEqual([1]);
    });

    it('responde 404 si es de otra planta o no existe', async () => {
      employees.exists.mockResolvedValue(false);

      await expect(
        as(() => service.assertEmployeeInUserPlants(7)),
      ).rejects.toThrow(new NotFoundException('Empleado #7 no encontrado'));
    });

    it('un usuario sin plantas no consulta y responde 404', async () => {
      await expect(
        runAsUser(buildUser({ manufacturingPlants: [] }), () =>
          service.assertEmployeeInUserPlants(7),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(employees.exists).not.toHaveBeenCalled();
    });
  });

  describe('validateDeliveryFrequency', () => {
    const validate = () => as(() => service.validateDeliveryFrequency(3, 7));

    it('busca el equipo solo en las plantas del usuario (ajeno → 404)', async () => {
      await expect(validate()).rejects.toThrow(
        new NotFoundException('Equipo #3 no encontrado.'),
      );
      const [{ where }] = equipments.findOne.mock.calls[0] as [
        { where: { manufacturingPlant: { id: unknown } } },
      ];
      expect(operand(where.manufacturingPlant.id)).toEqual([1]);
    });

    it('sin entregas previas se puede entregar', async () => {
      equipments.findOne.mockResolvedValue({
        id: 3,
        deliveryFrequency: 30,
      } as Equipment);

      await expect(validate()).resolves.toEqual({
        canDeliver: true,
        message: 'El equipo puede ser entregado.',
      });
    });

    it('si ya pasó la frecuencia desde la última entrega se puede entregar', async () => {
      equipments.findOne.mockResolvedValue({
        id: 3,
        deliveryFrequency: 30,
      } as Equipment);
      eppEquipments.findOne.mockResolvedValue({
        deliveryDate: new Date(Date.now() - 31 * DAY),
      } as EppEquipment);

      await expect(validate()).resolves.toMatchObject({ canDeliver: true });
    });

    it('si no ha pasado la frecuencia indica los días que faltan', async () => {
      equipments.findOne.mockResolvedValue({
        id: 3,
        deliveryFrequency: 30,
      } as Equipment);
      eppEquipments.findOne.mockResolvedValue({
        deliveryDate: new Date(Date.now() - 20 * DAY),
      } as EppEquipment);

      await expect(validate()).resolves.toEqual({
        canDeliver: false,
        message:
          'El equipo no puede ser entregado. Faltan 10 día(s) para la próxima entrega.',
      });
    });

    it('sin frecuencia configurada siempre se puede entregar', async () => {
      equipments.findOne.mockResolvedValue({
        id: 3,
        deliveryFrequency: null,
      } as Equipment);
      eppEquipments.findOne.mockResolvedValue({
        deliveryDate: new Date(),
      } as EppEquipment);

      await expect(validate()).resolves.toMatchObject({ canDeliver: true });
    });
  });

  describe('create', () => {
    const dto = {
      employeeId: 7,
      signature: 'firma',
      equipments: [
        { id: 3, quantity: 1, observations: 'talla M' },
        { id: 4, quantity: 2, observations: '' },
      ],
    };
    const withFrequency = { id: 3, deliveryFrequency: 30 };
    const withoutFrequency = { id: 4, deliveryFrequency: null };
    /** Renglones del único save del historial. */
    const savedRows = () =>
      eppEquipments.save.mock.calls[0][0] as unknown as Record<
        string,
        unknown
      >[];

    beforeEach(() => {
      employees.findOne.mockResolvedValue({
        id: 7,
        manufacturingPlants: [{ id: 1 }],
      } as Employee);
      equipments.find.mockResolvedValue(
        [withFrequency, withoutFrequency].map((base) => ({
          ...base,
          manufacturingPlant: { id: 1, timeZone: 'America/Bogota' },
        })) as never,
      );
      epps.save.mockImplementation(
        async (epp) => ({ id: 50, ...epp }) as never,
      );
    });

    it('guarda la entrega con quien la registra y un renglón por equipo', async () => {
      await expect(as(() => service.create(dto))).resolves.toEqual({
        message: 'EPP created successfully',
      });

      expect(epps.save).toHaveBeenCalledWith(
        expect.objectContaining({
          employee: expect.objectContaining({ id: 7 }),
          signature: 'firma',
          createBy: expect.objectContaining({ id: user.id }),
        }),
      );
      // Un solo INSERT con todos los renglones (antes, uno por equipo).
      expect(eppEquipments.save).toHaveBeenCalledTimes(1);
      expect(savedRows()).toEqual([
        expect.objectContaining({
          quantity: 1,
          observations: 'talla M',
          equipment: expect.objectContaining({ id: 3 }),
          epp: expect.objectContaining({ id: 50 }),
        }),
        expect.objectContaining({
          quantity: 2,
          equipment: expect.objectContaining({ id: 4 }),
        }),
      ]);
    });

    it('busca todos los equipos y sus últimas entregas en una consulta cada uno', async () => {
      await as(() => service.create(dto));

      expect(equipments.find).toHaveBeenCalledTimes(1);
      const [{ where }] = equipments.find.mock.calls[0] as [
        { where: { id: unknown; manufacturingPlant: { id: unknown } } },
      ];
      expect(operand(where.id)).toEqual([3, 4]);
      expect(operand(where.manufacturingPlant.id)).toEqual([1]);
      expect(equipments.findOne).not.toHaveBeenCalled();
      // Historial solo de los equipos con frecuencia, del empleado.
      expect(eppEquipments.find).toHaveBeenCalledTimes(1);
      const [history] = eppEquipments.find.mock.calls[0] as [
        {
          where: {
            equipment: { id: unknown };
            epp: { employee: { id: number } };
          };
          order: object;
        },
      ];
      expect(operand(history.where.equipment.id)).toEqual([3]);
      expect(history.where.epp.employee.id).toBe(7);
      expect(history.order).toEqual({ deliveryDate: 'DESC' });
      expect(eppEquipments.findOne).not.toHaveBeenCalled();
    });

    it('sin equipos con frecuencia no consulta el historial', async () => {
      equipments.find.mockResolvedValue([
        {
          ...withoutFrequency,
          manufacturingPlant: { id: 1, timeZone: 'America/Mexico_City' },
        },
      ] as never);

      await as(() =>
        service.create({ ...dto, equipments: [dto.equipments[1]] }),
      );

      expect(eppEquipments.find).not.toHaveBeenCalled();
      expect(savedRows()).toHaveLength(1);
    });

    it('valida todos los equipos antes de guardar la cabecera', async () => {
      equipments.find.mockResolvedValue([
        {
          ...withFrequency,
          manufacturingPlant: { id: 1, timeZone: 'America/Mexico_City' },
        },
      ] as never);
      await expect(as(() => service.create(dto))).rejects.toThrow(
        new NotFoundException('Equipo #4 no encontrado.'),
      );
      expect(epps.save).not.toHaveBeenCalled();
      expect(eppEquipments.save).not.toHaveBeenCalled();
    });

    it('no permite equipos de una planta del usuario que no corresponda al empleado', async () => {
      equipments.find.mockResolvedValue([
        {
          id: 3,
          manufacturingPlant: { id: 2, timeZone: 'America/Bogota' },
        },
      ] as Equipment[]);
      await expect(as(() => service.create(dto))).rejects.toThrow(
        NotFoundException,
      );
      expect(epps.save).not.toHaveBeenCalled();
    });

    it('propaga el error de persistencia para revertir la transacción', async () => {
      eppEquipments.save.mockRejectedValueOnce(new Error('fallo de renglón'));
      await expect(as(() => service.create(dto))).rejects.toThrow(
        'fallo de renglón',
      );
      expect(epps.manager.transaction).toHaveBeenCalledTimes(1);
    });

    it('marca fuera de rango la entrega de un equipo antes de su frecuencia', async () => {
      // Más reciente primero (order DESC): cuenta la de hace 5 días.
      eppEquipments.find.mockResolvedValue([
        { equipment: { id: 3 }, deliveryDate: new Date(Date.now() - 5 * DAY) },
        { equipment: { id: 3 }, deliveryDate: new Date(Date.now() - 90 * DAY) },
      ] as EppEquipment[]);

      await as(() => service.create(dto));

      const rows = savedRows();
      expect(rows[0]).toMatchObject({ outOfRangeDelivery: true });
      // Sin frecuencia no se valida: el campo queda sin definir.
      expect(rows[1].outOfRangeDelivery).toBeUndefined();
    });

    it('dentro de la frecuencia permitida no la marca', async () => {
      eppEquipments.find.mockResolvedValue([
        { equipment: { id: 3 }, deliveryDate: new Date(Date.now() - 40 * DAY) },
      ] as EppEquipment[]);

      await as(() => service.create(dto));

      expect(savedRows()[0]).toMatchObject({
        outOfRangeDelivery: false,
      });
    });

    it('la fecha de entrega es el día local de la planta del equipo', async () => {
      await as(() => service.create(dto));

      const { deliveryDate } = savedRows()[0] as { deliveryDate: Date };
      expect(deliveryDate.getUTCHours()).toBe(0);
    });

    it('si el empleado se desactiva antes del bloqueo responde 404 sin guardar', async () => {
      employees.findOne
        .mockResolvedValueOnce({
          id: 7,
          manufacturingPlants: [{ id: 1 }],
        } as never)
        .mockResolvedValueOnce(null);

      await expect(as(() => service.create(dto))).rejects.toThrow(
        new NotFoundException('Colaborador #7 no encontrado.'),
      );
      expect(epps.save).not.toHaveBeenCalled();
    });

    it('busca al empleado solo en las plantas del usuario (ajeno → 404 sin guardar)', async () => {
      employees.findOne.mockResolvedValue(null);

      await expect(as(() => service.create(dto))).rejects.toThrow(
        new NotFoundException('Colaborador #7 no encontrado.'),
      );
      const [{ where }] = employees.findOne.mock.calls[0] as [
        { where: { manufacturingPlants: { id: unknown } } },
      ];
      expect(operand(where.manufacturingPlants.id)).toEqual([1]);
      expect(epps.save).not.toHaveBeenCalled();
    });

    it('un equipo de otra planta o inactivo responde 404 sin guardar', async () => {
      equipments.find.mockResolvedValue([]);

      await expect(as(() => service.create(dto))).rejects.toThrow(
        new NotFoundException('Equipo #3 no encontrado.'),
      );
      expect(epps.save).not.toHaveBeenCalled();
    });

    it('un usuario sin plantas no consulta empleados y responde 404', async () => {
      await expect(
        runAsUser(buildUser({ manufacturingPlants: [] }), () =>
          service.create(dto),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(employees.findOne).not.toHaveBeenCalled();
    });
  });

  describe('getDownloadFileName', () => {
    it('usa plantas ordenadas, código, nombre y puesto del empleado', async () => {
      employees.findOne.mockResolvedValue({
        code: 123,
        name: 'Ana Pérez',
        position: { name: 'Operador' },
        manufacturingPlants: [
          { id: 2, name: 'Manizales' },
          { id: 1, name: 'Tepotzotlán' },
        ],
      } as never);

      const name = await service.getDownloadFileName(7, 'America/Bogota');

      // Plantas ordenadas por id, sin acentos ni espacios; hora de Bogotá.
      expect(name).toMatch(
        /^EPP_Tepotzotlan\+Manizales_123_AnaPerez_Operador_\d{4}-\d{2}-\d{2}_\d{4}_UTC-05\.xlsx$/,
      );
    });

    it('sin datos del empleado igual devuelve un nombre válido', async () => {
      await expect(service.getDownloadFileName(7)).resolves.toMatch(
        /^EPP_.*\.xlsx$/,
      );
    });

    it('en petición HTTP filtra las plantas del empleado por las del usuario', async () => {
      employees.findOne.mockResolvedValue({
        code: 123,
        name: 'Ana Pérez',
        position: { name: 'Operador' },
        manufacturingPlants: [
          { id: 2, name: 'Manizales' },
          { id: 1, name: 'Tepotzotlán' },
        ],
      } as never);

      const name = await as(() =>
        service.getDownloadFileName(7, 'America/Bogota'),
      );

      expect(name).toMatch(
        /^EPP_Tepotzotlan_123_AnaPerez_Operador_\d{4}-\d{2}-\d{2}_\d{4}_UTC-05\.xlsx$/,
      );
      expect(name).not.toContain('Manizales');
    });
  });

  describe('historial', () => {
    it('findEppsByEmployeeId deja fuera entregas y renglones inactivos', async () => {
      epps.find.mockResolvedValue([
        buildEpp({ id: 1 }, [
          { id: 10, isActive: true },
          { id: 11, isActive: false },
        ]),
        buildEpp({ id: 2, isActive: false }),
        buildEpp({ id: 3 }, [{ id: 30, isActive: false }]),
      ]);

      const result = await as(() => service.findEppsByEmployeeId(7));

      expect(result.map(({ id }) => id)).toEqual([1]);
      expect(result[0].equipments.map(({ id }) => id)).toEqual([10]);
    });
  });

  describe('findPaginated', () => {
    const qb = () => employees.queryBuilder;

    beforeEach(() => {
      qb().getManyAndCount.mockResolvedValue([
        [{ id: 1 }, { id: 2 }] as never,
        2,
      ]);
    });

    it('pagina, ordena y arma el historial de cada empleado de la página', async () => {
      epps.find.mockResolvedValue([
        { ...buildEpp({ id: 5 }), employee: { id: 1 } },
        { ...buildEpp({ id: 6 }), employee: { id: 1 } },
      ] as never);

      const result = await service.findPaginated({
        manufacturingPlantId: 1,
        page: 2,
        limit: 5,
        orderBy: 'code',
        order: 'desc',
      });

      expect(result).toMatchObject({ count: 2, page: 2, limit: 5 });
      expect(result.data[0].epps.map(({ id }) => id)).toEqual([5, 6]);
      expect(result.data[1].epps).toEqual([]);
      // Planta en EXISTS, sin join: una fila por empleado.
      expect(qb().innerJoin).not.toHaveBeenCalled();
      expect(qb().andWhere).toHaveBeenCalledWith(
        expect.stringContaining('FROM employees_manufacturing_plants'),
        { manufacturingPlantId: 1 },
      );
      expect(qb().orderBy).toHaveBeenCalledWith(
        'employee.code',
        'DESC',
        'NULLS LAST',
      );
      // LIMIT/OFFSET directos: skip/take agregaba una consulta DISTINCT.
      expect(qb().offset).toHaveBeenCalledWith(5);
      expect(qb().limit).toHaveBeenCalledWith(5);
      expect(qb().skip).not.toHaveBeenCalled();
    });

    it('acota página y límite y ordena por nombre ascendente por defecto', async () => {
      await service.findPaginated({
        manufacturingPlantId: 1,
        page: -3,
        limit: 1000,
      });

      expect(qb().orderBy).toHaveBeenCalledWith(
        'employee.name',
        'ASC',
        'NULLS LAST',
      );
      expect(qb().offset).toHaveBeenCalledWith(0);
      expect(qb().limit).toHaveBeenCalledWith(100);
    });

    it('aplica filtros de equipo, fechas, área, puesto y búsqueda (escapando comodines)', async () => {
      await service.findPaginated({
        manufacturingPlantId: 1,
        equipmentId: 3,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
        areaId: 4,
        positionId: 5,
        search: ' 50%_a ',
      });

      const [existsSql, existsParams] = qb().andWhere.mock.calls[1] as [
        string,
        object,
      ];
      expect(existsSql).toContain('epp_equipment."equipmentId" = :equipmentId');
      expect(existsSql).toContain('"deliveryDate" >= :startDate');
      expect(existsSql).toContain('"deliveryDate" <= :endDate');
      expect(existsParams).toEqual({
        equipmentId: 3,
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      });
      expect(qb().andWhere).toHaveBeenCalledWith('area.id = :areaId', {
        areaId: 4,
      });
      expect(qb().andWhere).toHaveBeenCalledWith('position.id = :positionId', {
        positionId: 5,
      });
      expect(qb().andWhere).toHaveBeenCalledWith(expect.any(Brackets), {
        term: '%50\\%\\_a%',
      });
    });

    it('la búsqueda compara nombre o cédula', async () => {
      await service.findPaginated({ manufacturingPlantId: 1, search: 'ana' });

      const [brackets] = qb().andWhere.mock.calls.find(
        ([condition]) => condition instanceof Brackets,
      ) as [Brackets];
      const inner = { where: jest.fn(), orWhere: jest.fn() };
      inner.where.mockReturnValue(inner);
      brackets.whereFactory(inner as never);
      expect(inner.where).toHaveBeenCalledWith('employee.name ILIKE :term');
      expect(inner.orWhere).toHaveBeenCalledWith(
        'CAST(employee.code AS TEXT) ILIKE :term',
      );
    });

    it('sin filtros opcionales no los agrega', async () => {
      await service.findPaginated({ manufacturingPlantId: 1 });

      const [existsSql, existsParams] = qb().andWhere.mock.calls[1] as [
        string,
        object,
      ];
      expect(existsSql).not.toContain(':equipmentId');
      expect(existsParams).toEqual({});
      // Solo planta y entregas activas.
      expect(qb().andWhere).toHaveBeenCalledTimes(2);
    });

    it('con withHistory=false responde la página sin consultar el historial', async () => {
      const result = await service.findPaginated({
        manufacturingPlantId: 1,
        withHistory: 'false',
      });

      expect(result).toEqual({
        data: [{ id: 1 }, { id: 2 }],
        count: 2,
        page: 1,
        limit: 10,
      });
      expect(epps.find).not.toHaveBeenCalled();
    });

    it('sin empleados en la página no consulta el historial', async () => {
      qb().getManyAndCount.mockResolvedValue([[], 0]);

      await expect(
        service.findPaginated({ manufacturingPlantId: 1 }),
      ).resolves.toMatchObject({ data: [], count: 0 });
      expect(epps.find).not.toHaveBeenCalled();
    });
  });

  describe('findEmployeeHistory', () => {
    const history = () =>
      as(() => service.findEmployeeHistory(7, 1)) as Promise<
        Record<string, unknown>[]
      >;

    beforeEach(() => employees.exists.mockResolvedValue(true));

    it('una fila por equipo activo de la planta, con la firma y quién entregó', async () => {
      epps.find.mockResolvedValue([
        buildEpp(
          {
            id: 1,
            signature: 'data:firma-1',
            createBy: { id: 10, name: 'Ana', email: 'ana@x.test' } as never,
          },
          [
            {
              id: 11,
              isActive: true,
              deliveryDate: '2026-01-05' as never,
              observations: 'Talla M',
              equipment: {
                id: 3,
                name: 'Casco',
                price: 100,
                manufacturingPlant: { id: 1 },
              } as never,
            },
            { id: 12, isActive: false },
            {
              id: 13,
              isActive: true,
              equipment: {
                id: 4,
                name: 'Guante',
                manufacturingPlant: { id: 2 },
              } as never,
            },
          ],
        ),
        buildEpp({ id: 2, isActive: false }),
      ]);

      await expect(history()).resolves.toEqual([
        {
          id: 11,
          deliveryDate: '2026-01-05',
          observations: 'Talla M',
          equipment: { id: 3, name: 'Casco' },
          signature: 'data:firma-1',
          createBy: { id: 10, name: 'Ana' },
        },
      ]);
    });

    it('consulta solo las entregas activas del empleado, en orden de registro', async () => {
      epps.find.mockResolvedValue([]);

      await expect(history()).resolves.toEqual([]);
      expect(epps.find).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { employee: { id: 7 }, isActive: true },
          order: { createdAt: 'ASC', equipments: { id: 'ASC' } },
        }),
      );
    });

    it('responde 404 si el empleado no es de las plantas del usuario', async () => {
      employees.exists.mockResolvedValue(false);

      await expect(history()).rejects.toBeInstanceOf(NotFoundException);
      expect(epps.find).not.toHaveBeenCalled();
    });
  });

  describe('findOne', () => {
    it('busca la entrega solo entre empleados de las plantas del usuario', async () => {
      epps.findOne.mockResolvedValue(buildEpp());

      await expect(as(() => service.findOne(50))).resolves.toMatchObject({
        id: 50,
      });
      const [{ where }] = epps.findOne.mock.calls[0] as [
        { where: { employee: { manufacturingPlants: { id: unknown } } } },
      ];
      expect(operand(where.employee.manufacturingPlants.id)).toEqual([1]);
    });

    it('una entrega sin equipos visibles en las plantas del usuario responde 404', async () => {
      epps.findOne.mockResolvedValue(
        buildEpp({}, [
          {
            id: 1,
            isActive: true,
            equipment: { manufacturingPlant: { id: 2 } } as never,
          },
        ]),
      );

      await expect(as(() => service.findOne(50))).rejects.toThrow(
        new NotFoundException('Entrega de EPP #50 no encontrada.'),
      );
    });

    it('una entrega de otra planta o inexistente responde 404', async () => {
      await expect(as(() => service.findOne(50))).rejects.toThrow(
        new NotFoundException('Entrega de EPP #50 no encontrada.'),
      );
    });
  });

  describe('removeHistory', () => {
    it('si la entrega incluye equipos de otra planta responde 404 sin borrar', async () => {
      eppEquipments.findOne.mockResolvedValue({
        id: 9,
        epp: {
          id: 50,
          equipments: [
            { equipment: { manufacturingPlant: { id: 1 } } },
            { equipment: { manufacturingPlant: { id: 2 } } },
          ],
        },
      } as never);

      await expect(as(() => service.removeHistory(9))).rejects.toThrow(
        new NotFoundException('Registro de historial no encontrado.'),
      );
      expect(epps.delete).not.toHaveBeenCalled();
    });

    it('borra la entrega completa y todos sus renglones', async () => {
      eppEquipments.findOne.mockResolvedValue({
        id: 9,
        epp: { id: 50, equipments: [] },
      } as EppEquipment);

      await expect(as(() => service.removeHistory(9))).resolves.toEqual({
        message:
          'Registro eliminado correctamente. Se borraron el EPP y su historial relacionado.',
      });
      expect(eppEquipments.queryBuilder.where).toHaveBeenCalledWith(
        '"eppId" = :eppId',
        { eppId: 50 },
      );
      expect(eppEquipments.queryBuilder.execute).toHaveBeenCalled();
      expect(epps.delete).toHaveBeenCalledWith(50);
    });

    it('un renglón de otra planta o inexistente responde 404 sin borrar', async () => {
      await expect(as(() => service.removeHistory(9))).rejects.toThrow(
        new NotFoundException('Registro de historial #9 no encontrado.'),
      );
      const [{ where }] = eppEquipments.findOne.mock.calls[0] as [
        {
          where: {
            epp: { employee: { manufacturingPlants: { id: unknown } } };
          };
        },
      ];
      expect(operand(where.epp.employee.manufacturingPlants.id)).toEqual([1]);
      expect(epps.delete).not.toHaveBeenCalled();
    });
  });
});
