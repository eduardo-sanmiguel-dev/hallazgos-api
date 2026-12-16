import {
  BadRequestException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';

import * as argon2 from 'argon2';
import { plainToInstance } from 'class-transformer';
import { FindOperator } from 'typeorm';

import {
  ROLE_ADMINISTRADOR,
  ROLE_SUPERVISOR,
} from '../shared/constants/index.js';
import {
  buildManufacturingPlant,
  buildUser,
  createServiceTestingModule,
  memoryCacheClient,
  mockProvider,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { ManufacturingPlantsService } from '../manufacturing-plants/manufacturing-plants.service.js';
import { ProcessesService } from '../processes/processes.service.js';
import { ZonesService } from '../zones/zones.service.js';
import { User } from './entities/user.entity.js';
import { GembaWalkObserver } from '../gemba-walk-observers/entities/gemba-walk-observer.entity.js';
import { UpdateUserDto } from './dto/update-user.dto.js';
import { UsersService } from './users.service.js';
import { CacheService } from '../shared/cache/cache.service.js';
import { ConfigService } from '@nestjs/config';

// Cuentas de prueba del equipo que no deben aparecer en los listados.
const TEST_ACCOUNTS = [
  'eduardo-266@hotmail.com',
  'eduardo-supervisor@hotmail.com',
  'eduardo-general@hotmail.com',
];

/** Valor de un operador de TypeORM (In, Not, ILike) para revisar filtros. */
const operand = (value: unknown) => (value as FindOperator<unknown>).value;

/** El filtro excluye exactamente estos correos (Not(In([...]))). */
const expectExcludes = (filter: unknown, emails: string[]) => {
  expect((filter as FindOperator<unknown>).type).toBe('not');
  expect(operand(filter)).toEqual(emails);
};

describe('UsersService', () => {
  let service: UsersService;
  let users: RepositoryMock<User>;
  let observers: RepositoryMock<GembaWalkObserver>;
  let plants: jest.Mocked<ManufacturingPlantsService>;
  let zones: jest.Mocked<ZonesService>;
  let processes: jest.Mocked<ProcessesService>;
  let cache: CacheService;

  const tepotzotlan = buildManufacturingPlant({ id: 1, name: 'Tepotzotlán' });
  const zone = { id: 10, name: 'Almacén' };
  const process = { id: 20, name: 'Producción' };

  beforeEach(async () => {
    const testing = await createServiceTestingModule(UsersService, {
      repositories: [User, GembaWalkObserver],
      providers: [
        mockProvider(ManufacturingPlantsService),
        mockProvider(ZonesService),
        mockProvider(ProcessesService),
        {
          provide: CacheService,
          useValue: new CacheService(
            { get: () => undefined } as unknown as ConfigService,
            memoryCacheClient(),
          ),
        },
      ],
    });
    service = testing.service;
    cache = testing.get(CacheService);
    users = testing.repository(User);
    observers = testing.repository(GembaWalkObserver);
    observers.count.mockResolvedValue(0);
    plants = testing.get(ManufacturingPlantsService);
    zones = testing.get(ZonesService);
    processes = testing.get(ProcessesService);

    plants.findAllByNames.mockResolvedValue([tepotzotlan]);
    zones.findAllByManufacturingPlantNames.mockResolvedValue([zone] as never);
    processes.findAllByManufacturingPlantNames.mockResolvedValue([
      process,
    ] as never);
  });

  describe('create', () => {
    // Como TypeORM: `create` arma la entidad y `save` corre @BeforeInsert.
    const emulateInsert = () => {
      users.create.mockImplementation((data) =>
        Object.assign(new User(), data),
      );
      users.save.mockImplementation(async (entity: User) => {
        await entity.hashPassword();
        return Object.assign(entity, { id: 55 });
      });
    };

    const dto = {
      name: 'Nueva Persona',
      email: 'nueva@hallazgos.test',
      password: 'Clave-inicial-1',
      rule: ROLE_SUPERVISOR,
      manufacturingPlantNames: ['Tepotzotlán'],
      zoneNames: ['Tepotzotlán - Almacén'],
      processNames: ['Tepotzotlán - Producción'],
    };

    beforeEach(() => {
      emulateInsert();
      users.findOne.mockResolvedValue(buildUser({ id: 55 }));
    });

    it('guarda el usuario con rol, plantas, zonas y procesos resueltos por nombre', async () => {
      await service.create(dto);

      expect(plants.findAllByNames).toHaveBeenCalledWith(['Tepotzotlán']);
      expect(zones.findAllByManufacturingPlantNames).toHaveBeenCalledWith([
        'Tepotzotlán - Almacén',
      ]);
      const saved = users.save.mock.calls[0][0] as User;
      expect(saved).toMatchObject({
        name: 'Nueva Persona',
        email: 'nueva@hallazgos.test',
        role: ROLE_SUPERVISOR,
        manufacturingPlants: [tepotzotlan],
        zones: [zone],
        processes: [process],
      });
    });

    it('sin plantNotifications no la manda: queda el default de la columna (recibe avisos)', async () => {
      await service.create(dto);

      // undefined: TypeORM no la incluye en el INSERT y aplica el default.
      expect(
        (users.save.mock.calls[0][0] as User).plantNotifications,
      ).toBeUndefined();
    });

    it('el administrador puede crearlo sin avisos de la planta', async () => {
      await service.create({ ...dto, plantNotifications: false });

      expect(users.save.mock.calls[0][0]).toMatchObject({
        plantNotifications: false,
      });
    });

    it('guarda la contraseña hasheada, nunca en texto plano', async () => {
      await service.create(dto);

      const saved = users.save.mock.calls[0][0] as User;
      expect(saved.password).not.toBe('Clave-inicial-1');
      await expect(
        argon2.verify(saved.password, 'Clave-inicial-1'),
      ).resolves.toBe(true);
    });

    it('devuelve el usuario recién creado con sus relaciones', async () => {
      const reloaded = buildUser({ id: 55, name: 'Nueva Persona' });
      users.findOne.mockResolvedValue(reloaded);

      await expect(service.create(dto)).resolves.toBe(reloaded);
      expect(users.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 55, isActive: true }),
        }),
      );
    });

    it('sin zonas ni procesos no asigna ninguno', async () => {
      zones.findAllByManufacturingPlantNames.mockResolvedValue([]);
      processes.findAllByManufacturingPlantNames.mockResolvedValue([]);

      await service.create({ ...dto, zoneNames: [], processNames: [] });

      const saved = users.save.mock.calls[0][0] as User;
      expect(saved.zones).toBeUndefined();
      expect(saved.processes).toBeUndefined();
    });

    // (La contraseña obligatoria al crear se valida en CreateUserDto:
    // ver dto/user-dtos.spec.ts.)

    it('debe lanzar BadRequestException si alguna planta no existe o está inactiva', async () => {
      plants.findAllByNames.mockResolvedValue([tepotzotlan]);

      await expect(
        service.create({
          ...dto,
          manufacturingPlantNames: ['Tepotzotlán', 'Planta fantasma'],
        }),
      ).rejects.toThrow(
        new BadRequestException(
          'Plantas no encontradas o inactivas: Planta fantasma',
        ),
      );
      expect(users.save).not.toHaveBeenCalled();
    });

    it('debe lanzar BadRequestException si no se asigna ninguna planta', async () => {
      await expect(
        service.create({ ...dto, manufacturingPlantNames: [] }),
      ).rejects.toThrow(
        new BadRequestException('Debe asignar al menos una planta'),
      );
      expect(plants.findAllByNames).not.toHaveBeenCalled();
      expect(users.save).not.toHaveBeenCalled();
    });

    it('sin las listas de zonas ni procesos no asigna ninguno', async () => {
      zones.findAllByManufacturingPlantNames.mockResolvedValue([]);
      processes.findAllByManufacturingPlantNames.mockResolvedValue([]);
      const { zoneNames: _zones, processNames: _processes, ...rest } = dto;

      await service.create(rest as never);

      const saved = users.save.mock.calls[0][0] as User;
      expect(saved.zones).toBeUndefined();
      expect(saved.processes).toBeUndefined();
    });

    it('sin la lista de plantas responde 400', async () => {
      await expect(
        service.create({ ...dto, manufacturingPlantNames: undefined }),
      ).rejects.toThrow(
        new BadRequestException('Debe asignar al menos una planta'),
      );
    });

    it('acepta nombres de planta repetidos (cuenta cada planta una vez)', async () => {
      await service.create({
        ...dto,
        manufacturingPlantNames: ['Tepotzotlán', 'Tepotzotlán'],
      });

      expect(plants.findAllByNames).toHaveBeenCalledWith(['Tepotzotlán']);
      expect(users.save).toHaveBeenCalled();
    });

    it('rechaza con 404 zonas o procesos de una planta no asignada al usuario o sin formato válido', async () => {
      await expect(
        service.create({
          ...dto,
          zoneNames: ['Manizales - Almacén'],
        }),
      ).rejects.toThrow(
        new NotFoundException('Zona no pertenece a las plantas asignadas'),
      );
      await expect(
        service.create({
          ...dto,
          zoneNames: ['SinSeparador'],
        }),
      ).rejects.toThrow(
        new NotFoundException('Zona no pertenece a las plantas asignadas'),
      );
      await expect(
        service.create({
          ...dto,
          processNames: ['Manizales - Producción'],
        }),
      ).rejects.toThrow(
        new NotFoundException('Proceso no pertenece a las plantas asignadas'),
      );
      expect(users.save).not.toHaveBeenCalled();
    });

    it('en petición HTTP también rechaza zonas/procesos fuera de las plantas del administrador en sesión', async () => {
      const manizales = buildManufacturingPlant({ id: 2, name: 'Manizales' });
      plants.findAllByNames.mockResolvedValue([tepotzotlan, manizales]);
      const admin = buildUser({
        id: 1,
        role: ROLE_ADMINISTRADOR,
        manufacturingPlants: [tepotzotlan],
      });

      await expect(
        runAsUser(admin, () =>
          service.create({
            ...dto,
            manufacturingPlantNames: ['Tepotzotlán', 'Manizales'],
            zoneNames: ['Manizales - Almacén'],
          }),
        ),
      ).rejects.toThrow(
        new NotFoundException('Zona no pertenece a las plantas asignadas'),
      );
      await expect(
        runAsUser(
          buildUser({
            id: 1,
            role: ROLE_ADMINISTRADOR,
            manufacturingPlants: undefined as never,
          }),
          () => service.create(dto),
        ),
      ).rejects.toThrow(
        new NotFoundException('Zona no pertenece a las plantas asignadas'),
      );
    });
  });

  describe('findAll', () => {
    const lastPageArgs = () => users.findAndCount.mock.calls.at(-1)[0];
    const lastFindArgs = () => users.find.mock.calls.at(-1)[0];

    beforeEach(() => {
      users.findAndCount.mockResolvedValue([[], 0]);
    });

    it('sin page ni limit responde la primera página, nunca todos', async () => {
      const result = await service.findAll({} as never);

      const { where, order, relations, take, skip } = lastPageArgs();
      expect(where).toEqual([{ isActive: true }]);
      expect(order).toEqual({ id: 'DESC' });
      // La tabla solo muestra plantas: zonas y procesos se cargan al editar.
      expect(relations).toEqual(['manufacturingPlants']);
      expect({ take, skip }).toEqual({ take: 10, skip: 0 });
      expect(result).toEqual({ data: [], count: 0 });
      expect(users.find).not.toHaveBeenCalled();
    });

    it('view=options no carga relaciones: solo id, nombre, correo y rol', async () => {
      await service.findAll({ view: 'options' } as never);

      const args = lastFindArgs();
      expect(args.select).toEqual({
        id: true,
        name: true,
        email: true,
        role: true,
      });
      expect(args).not.toHaveProperty('relations');
      expect(args.order).toEqual({ name: 'ASC' });
      expect(users.findAndCount).not.toHaveBeenCalled();
    });

    it('view=options con page también pagina', async () => {
      await service.findAll({ view: 'options', page: 2, limit: 5 } as never);

      expect(lastPageArgs()).toMatchObject({ take: 5, skip: 5 });
      expect(users.find).not.toHaveBeenCalled();
    });

    it('con plantas permitidas deja en cada usuario solo esas (nunca plantas ajenas)', async () => {
      users.findAndCount.mockResolvedValue([
        [
          buildUser({
            manufacturingPlants: [
              buildManufacturingPlant({ id: 1 }),
              buildManufacturingPlant({ id: 2 }),
            ],
          }),
        ],
        1,
      ]);

      const { data } = (await service.findAll({} as never, [2])) as {
        data: User[];
      };

      expect(data[0].manufacturingPlants.map((p) => p.id)).toEqual([2]);
    });

    it('filtrar por planta deja en cada usuario solo esa planta', async () => {
      users.findAndCount.mockResolvedValue([
        [
          buildUser({
            manufacturingPlants: [
              buildManufacturingPlant({ id: 1 }),
              buildManufacturingPlant({ id: 2 }),
            ],
          }),
        ],
        1,
      ]);

      const { data } = (await service.findAll({
        manufacturingPlantId: '1',
      } as never)) as { data: User[] };

      expect(data[0].manufacturingPlants.map((p) => p.id)).toEqual([1]);
    });

    it('sin filtro de planta ni plantas permitidas conserva todas', async () => {
      users.findAndCount.mockResolvedValue([
        [
          buildUser({
            manufacturingPlants: [
              buildManufacturingPlant({ id: 1 }),
              buildManufacturingPlant({ id: 2 }),
            ],
          }),
        ],
        1,
      ]);

      const { data } = (await service.findAll({} as never)) as {
        data: User[];
      };

      expect(data[0].manufacturingPlants).toHaveLength(2);
    });

    it('zoneIds filtra por cualquiera de esas zonas sin forzar el rol', async () => {
      await service.findAll({ zoneIds: ['3', '7'] } as never);

      const [where] = lastPageArgs().where as Record<string, unknown>[];
      expect(operand((where.zones as { id: unknown }).id)).toEqual([3, 7]);
      expect(where).not.toHaveProperty('role');
    });

    it('aplica los filtros de nombre, planta, rol y proceso', async () => {
      await service.findAll({
        name: 'ana',
        manufacturingPlantId: 1,
        rule: ROLE_ADMINISTRADOR,
        processId: 20,
      } as never);

      const [where] = lastPageArgs().where as Record<string, unknown>[];
      expect(operand(where.name)).toBe('%ana%');
      expect(
        operand((where.manufacturingPlants as { id: unknown }).id),
      ).toEqual([1]);
      expect(where.role).toBe(ROLE_ADMINISTRADOR);
      expect(operand((where.processes as { id: unknown }).id)).toEqual([20]);
    });

    it('filtrar por zona devuelve solo supervisores de esa zona', async () => {
      await service.findAll({
        zoneId: 10,
        rule: ROLE_ADMINISTRADOR,
      } as never);

      const [where] = lastPageArgs().where as Record<string, unknown>[];
      expect(operand((where.zones as { id: unknown }).id)).toEqual([10]);
      expect(where.role).toBe(ROLE_SUPERVISOR);
    });

    it('la búsqueda libre coincide por nombre o por correo', async () => {
      await service.findAll({ search: '  perez ' } as never);

      const where = lastPageArgs().where as Record<string, unknown>[];
      expect(where).toHaveLength(2);
      expect(operand(where[0].name)).toBe('%perez%');
      expect(operand(where[1].email)).toBe('%perez%');
    });

    it('ordena por la columna pedida en orderBy (campo|dirección)', async () => {
      await service.findAll({ orderBy: 'name|desc' } as never);

      expect(lastPageArgs().order).toMatchObject({
        name: { direction: 'DESC' },
      });
    });

    it('sin dirección ordena ascendente', async () => {
      await service.findAll({ orderBy: 'name' } as never);

      expect(lastPageArgs().order).toMatchObject({
        name: { direction: 'ASC' },
      });
    });

    it('acepta la columna en orderBy y la dirección en order (tablas)', async () => {
      await service.findAll({ orderBy: 'email', order: 'desc' } as never);

      expect(lastPageArgs().order).toMatchObject({
        email: { direction: 'DESC' },
      });
    });

    it('en los selectores ordena por la columna pedida', async () => {
      await service.findAll({
        view: 'options',
        orderBy: 'email|desc',
      } as never);

      expect(lastFindArgs().order).toEqual({ email: 'DESC' });
    });

    // El 400 por formato inválido lo da QueryUserDto (dto/user-dtos.spec.ts);
    // el servicio, además, nunca arma el orden con un valor fuera de la lista.
    it.each(['password', 'password|asc', 'name|asc; DROP TABLE "user"'])(
      'ignora un orderBy fuera del formato permitido (%s) y usa el orden por defecto',
      async (orderBy) => {
        await service.findAll({ orderBy } as never);

        expect(lastPageArgs().order).toEqual({ id: 'DESC' });
      },
    );

    describe('paginado', () => {
      it('pide solo la página solicitada y devuelve el total', async () => {
        users.findAndCount.mockResolvedValue([[buildUser()], 31]);

        const result = await service.findAll({ page: 3, limit: 10 } as never);

        expect(users.findAndCount).toHaveBeenCalledWith(
          expect.objectContaining({
            take: 10,
            skip: 20,
            order: { id: 'DESC' },
          }),
        );
        expect(result).toMatchObject({ count: 31 });
        expect(users.find).not.toHaveBeenCalled();
      });

      it('ordena la página en la BD por la columna pedida', async () => {
        await service.findAll({
          page: 1,
          limit: 10,
          orderBy: 'role',
          order: 'asc',
        } as never);

        expect(users.findAndCount.mock.calls[0][0].order).toEqual({
          role: { direction: 'ASC', nulls: 'LAST' },
          id: 'ASC',
        });
      });

      it('ordena las plantas de cada usuario por nombre', async () => {
        const user = buildUser({
          manufacturingPlants: [
            buildManufacturingPlant({ name: 'Tepotzotlán' }),
            buildManufacturingPlant({ name: 'Manizales' }),
          ],
        });
        users.findAndCount.mockResolvedValue([[user], 1]);

        const { data } = (await service.findAll({
          page: 1,
          limit: 10,
        } as never)) as { data: User[] };

        expect(data[0].manufacturingPlants.map((p) => p.name)).toEqual([
          'Manizales',
          'Tepotzotlán',
        ]);
      });
    });
  });

  describe('findAllByPlant', () => {
    it('en la planta 3 solo devuelve la lista fija de correos, sin distinguir mayúsculas', async () => {
      await service.findAllByPlant(3);

      const { where } = users.find.mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      const filter = where.email as FindOperator<unknown>;
      expect(filter.type).toBe('raw');
      expect(
        (filter as unknown as { getSql: (alias: string) => string }).getSql(
          '"email"',
        ),
      ).toBe('LOWER("email") IN (:...plant3Emails)');
      expect(where).toMatchObject({
        isActive: true,
        // Quien se dio de baja de los avisos de planta no se incluye.
        plantNotifications: true,
        manufacturingPlants: { id: 3 },
      });
      // La consulta real se prueba en test/db/users-relations.db-spec.ts.
      expect(filter.objectLiteralParameters).toEqual({
        plant3Emails: [
          'strujillo@hadamexico.com',
          'dspaggiari@hadamexico.com',
          'aholguin@hada.com.co',
          'cvelasquez@hada.com.co',
          'sst@hadamexico.com',
          'btorres@hadainternational.com',
        ],
      });
    });

    it('en otras plantas devuelve los activos de la planta sin las cuentas de prueba', async () => {
      await service.findAllByPlant(1);

      const { where } = users.find.mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(where).toMatchObject({
        isActive: true,
        plantNotifications: true,
        manufacturingPlants: { id: 1 },
      });
      expectExcludes(where.email, TEST_ACCOUNTS);
    });
  });

  describe('findSessionUser', () => {
    it('la siguiente petición sale del caché hasta que se invalida "sessions"', async () => {
      users.find.mockResolvedValue([buildUser({ id: 9, name: 'Ana' })]);

      await service.findSessionUser(9);
      const cached = await service.findSessionUser(9);
      expect(cached.name).toBe('Ana');
      expect(users.find).toHaveBeenCalledTimes(1);

      // Otra cuenta no comparte la entrada.
      users.find.mockResolvedValue([buildUser({ id: 10, name: 'Luis' })]);
      await expect(service.findSessionUser(10)).resolves.toMatchObject({
        name: 'Luis',
      });

      // Guardar un usuario o sus plantas invalida (subscriber de TypeORM).
      users.find.mockResolvedValue([buildUser({ id: 9, name: 'Ana María' })]);
      await cache.invalidate(['sessions']);
      await expect(service.findSessionUser(9)).resolves.toMatchObject({
        name: 'Ana María',
      });
      expect(users.find).toHaveBeenCalledTimes(3);
    });

    it('un usuario no encontrado no se guarda en el caché', async () => {
      users.find.mockResolvedValueOnce([]);
      await expect(service.findSessionUser(9)).rejects.toThrow(
        NotFoundException,
      );

      users.find.mockResolvedValueOnce([buildUser({ id: 9 })]);
      await expect(service.findSessionUser(9)).resolves.toMatchObject({
        id: 9,
      });
    });

    it('una sola consulta: usuario activo con sus plantas activas, sin zonas ni procesos', async () => {
      const user = buildUser({ id: 9 });
      users.find.mockResolvedValue([user]);

      await expect(service.findSessionUser(9)).resolves.toEqual(
        JSON.parse(JSON.stringify(user)),
      );
      expect(users.find).toHaveBeenCalledTimes(1);
      expect(users.find.mock.calls[0][0]).toEqual({
        where: {
          id: 9,
          isActive: true,
          manufacturingPlants: { isActive: true },
        },
        relations: ['manufacturingPlants'],
      });
      // find (sin take): TypeORM no agrega la consulta previa de ids DISTINCT.
      expect(users.findOne).not.toHaveBeenCalled();
    });

    it('deja fuera las plantas inactivas (son los permisos de la sesión)', async () => {
      users.find.mockResolvedValue([
        buildUser({
          id: 9,
          manufacturingPlants: [
            buildManufacturingPlant({ id: 1, isActive: true }),
            buildManufacturingPlant({ id: 2, isActive: false }),
          ],
        }),
      ]);

      const user = await service.findSessionUser(9);

      expect(user.manufacturingPlants.map((p) => p.id)).toEqual([1]);
    });

    it('NotFoundException si no existe, está inactivo o no tiene plantas activas', async () => {
      users.find.mockResolvedValue([]);

      await expect(service.findSessionUser(9)).rejects.toThrow(
        new NotFoundException('Usuario #9 no encontrado'),
      );
    });
  });

  describe('findOne', () => {
    it('devuelve el usuario activo con sus relaciones', async () => {
      const user = buildUser({ id: 9 });
      users.findOne.mockResolvedValue(user);

      await expect(service.findOne(9)).resolves.toBe(user);
      expect(users.findOne.mock.calls[0][0]).toMatchObject({
        relations: ['manufacturingPlants'],
      });
      expect(users.findOne.mock.calls[0][0]).not.toHaveProperty(
        'relationLoadStrategy',
      );
      // Zonas y procesos (con su planta), en consultas aparte.
      expect(users.find.mock.calls.map(([args]) => args.relations)).toEqual([
        ['zones', 'zones.manufacturingPlant'],
        ['processes', 'processes.manufacturingPlant'],
      ]);
    });

    // Es el usuario en sesión: sus plantas son sus permisos.
    it('deja fuera las plantas inactivas del usuario', async () => {
      users.findOne.mockResolvedValue(
        buildUser({
          id: 9,
          manufacturingPlants: [
            buildManufacturingPlant({ id: 1, isActive: true }),
            buildManufacturingPlant({ id: 2, isActive: false }),
          ],
        }),
      );

      const user = await service.findOne(9);

      expect(user.manufacturingPlants.map((p) => p.id)).toEqual([1]);
    });

    it('debe lanzar NotFoundException si no existe, está inactivo o no tiene plantas activas', async () => {
      users.findOne.mockResolvedValue(null);

      await expect(service.findOne(9)).rejects.toThrow(
        new NotFoundException('Usuario #9 no encontrado'),
      );
    });
  });

  describe('findManyByIds', () => {
    it('devuelve todos los usuarios pedidos en una sola consulta y sin plantas inactivas', async () => {
      const inactive = buildManufacturingPlant({ id: 2, isActive: false });
      const u1 = buildUser({
        id: 1,
        manufacturingPlants: [tepotzotlan, inactive],
      });
      const u2 = buildUser({ id: 2, manufacturingPlants: [tepotzotlan] });
      users.find.mockResolvedValue([u2, u1]);

      const result = await service.findManyByIds([1, 2]);

      expect(result.map((u) => u.id)).toEqual([1, 2]);
      expect(result[0].manufacturingPlants).toEqual([tepotzotlan]);
    });

    it('lanza NotFoundException si falta alguno de los usuarios pedidos', async () => {
      users.find.mockResolvedValue([buildUser({ id: 1 })]);

      await expect(service.findManyByIds([1, 99])).rejects.toThrow(
        new NotFoundException('Usuario #99 no encontrado'),
      );
    });
  });

  describe.each([
    ['findSupervisor', 'zones', { zoneId: 10 }],
    ['findProcesses', 'processes', { processId: 20 }],
  ] as const)('%s', (method, relation, filter) => {
    const call = (supervisorId = 0) =>
      service[method]({
        manufacturingPlantId: 1,
        supervisorId,
        zoneId: 0,
        processId: 0,
        ...filter,
      });

    it(`devuelve supervisores activos de la planta y ${relation}, sin cuentas de prueba`, async () => {
      await call();

      const { where } = users.find.mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(where).toMatchObject({
        isActive: true,
        role: ROLE_SUPERVISOR,
        manufacturingPlants: { id: 1 },
        [relation]: { id: Object.values(filter)[0] },
      });
      expect(where).not.toHaveProperty('id');
      expectExcludes(where.email, TEST_ACCOUNTS);
    });

    it('con supervisorId devuelve solo ese supervisor', async () => {
      await call(77);

      const { where } = users.find.mock.calls[0][0] as {
        where: Record<string, unknown>;
      };
      expect(where).toMatchObject({ id: 77, role: ROLE_SUPERVISOR });
    });
  });

  describe('getSupervisors', () => {
    it('devuelve los supervisores de las plantas del usuario en sesión', async () => {
      const me = buildUser({
        manufacturingPlants: [
          buildManufacturingPlant({ id: 1 }),
          buildManufacturingPlant({ id: 2 }),
        ],
      });

      await runAsUser(me, () => service.getSupervisors());

      const { where, order } = users.find.mock.calls[0][0] as {
        where: Record<string, unknown>;
        order: unknown;
      };
      expect(where).toMatchObject({ isActive: true, role: ROLE_SUPERVISOR });
      expect(
        operand((where.manufacturingPlants as { id: unknown }).id),
      ).toEqual([1, 2]);
      expect(order).toEqual({ name: 'ASC' });
    });

    it('cada supervisor trae solo las plantas del usuario en sesión', async () => {
      const me = buildUser({
        manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
      });
      users.find.mockResolvedValue([
        buildUser({
          manufacturingPlants: [
            buildManufacturingPlant({ id: 1 }),
            buildManufacturingPlant({ id: 2 }),
          ],
        }),
      ]);

      const [supervisor] = await runAsUser(me, () => service.getSupervisors());

      expect(supervisor.manufacturingPlants.map((p) => p.id)).toEqual([1]);
    });

    // pg marca obsoleto (y quitará en pg 9) consultar en una conexión que ya
    // está ejecutando otra: TypeORM lo hacía con relationLoadStrategy 'query'.
    it('carga zonas y procesos aparte, una consulta tras otra (nunca en paralelo)', async () => {
      const me = buildUser({
        manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
      });
      let inFlight = 0;
      let maxInFlight = 0;
      users.find.mockImplementation((async () => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 5));
        inFlight--;
        return [
          buildUser({
            id: 9,
            zones: [{ id: 10, name: 'Almacén' }] as never,
            processes: [{ id: 20, name: 'Producción' }] as never,
          }),
        ];
      }) as never);

      const [supervisor] = await runAsUser(me, () => service.getSupervisors());

      expect(users.find.mock.calls.map(([args]) => args.relations)).toEqual([
        ['manufacturingPlants'],
        ['zones'],
        ['processes'],
      ]);
      expect(users.find.mock.calls[1][0].where).toMatchObject({ id: {} });
      expect(maxInFlight).toBe(1);
      expect(supervisor.zones.map(({ id }) => id)).toEqual([10]);
      expect(supervisor.processes.map(({ id }) => id)).toEqual([20]);
    });

    it('ignora filas de relaciones de usuarios que no están en la lista', async () => {
      const me = buildUser({
        manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
      });
      users.find
        .mockResolvedValueOnce([buildUser({ id: 9 })])
        .mockResolvedValue([
          buildUser({ id: 9, zones: [zone] as never }),
          buildUser({ id: 99, zones: [zone] as never }),
        ]);

      const result = await runAsUser(me, () => service.getSupervisors());

      expect(result.map(({ id }) => id)).toEqual([9]);
      expect(result[0].zones).toEqual([zone]);
    });

    it('sin sesión responde 401', async () => {
      await expect(
        runAsUser(null, () => service.getSupervisors()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('getZoneSupervisors', () => {
    const me = buildUser({
      manufacturingPlants: [buildManufacturingPlant({ id: 1 })],
    });

    it('trae solo los supervisores activos de la zona y planta, sin relaciones', async () => {
      const rows = [{ id: 5, name: 'Ana', email: 'ana@x.test' }];
      users.find.mockResolvedValue(rows as never);

      await expect(
        runAsUser(me, () => service.getZoneSupervisors(1, 10)),
      ).resolves.toBe(rows);

      const args = users.find.mock.calls[0][0] as {
        where: Record<string, unknown>;
        select: unknown;
        order: unknown;
        relations?: unknown;
      };
      expect(args.where).toMatchObject({
        isActive: true,
        role: ROLE_SUPERVISOR,
        manufacturingPlants: { id: 1 },
        zones: { id: 10 },
      });
      expectExcludes(args.where.email, ['eduardo-supervisor@hotmail.com']);
      expect(args.select).toEqual({ id: true, name: true, email: true });
      expect(args.order).toEqual({ name: 'ASC' });
      expect(args).not.toHaveProperty('relations');
    });

    it('una planta que no es del usuario responde 404 sin consultar', async () => {
      await expect(
        runAsUser(me, () => service.getZoneSupervisors(2, 10)),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(users.find).not.toHaveBeenCalled();
    });
  });

  describe('getInformationCurrentUser', () => {
    it('devuelve los datos del usuario en sesión', async () => {
      const me = buildUser({ id: 12 });
      users.findOne.mockResolvedValue(me);

      await expect(
        runAsUser(me, () => service.getInformationCurrentUser()),
      ).resolves.toEqual({
        ...me,
        evidencePermissions: {
          supervisorOverride: false,
          cancelEvidence: false,
        },
        isGembaWalkObserver: false,
        eppAccess: false,
        hdsOnly: false,
        restrictedDashboard: false,
      });
      expect(users.findOne).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 12, isActive: true }),
        }),
      );
    });

    it('dice si es observador de Gemba Walk (sin otra petición del UI)', async () => {
      const me = buildUser({ id: 12 });
      users.findOne.mockResolvedValue(me);
      observers.count.mockResolvedValue(1);

      const user = await runAsUser(me, () =>
        service.getInformationCurrentUser(),
      );

      expect(user.isGembaWalkObserver).toBe(true);
      expect(observers.count).toHaveBeenCalledWith({
        where: {
          isActive: true,
          user: { id: 12 },
          gembaWalkZone: { isActive: true },
          manufacturingPlant: { isActive: true },
        },
      });
    });

    it('consulta si es observador a la vez que carga al usuario', async () => {
      const me = buildUser({ id: 12 });
      let release!: (user: User) => void;
      users.findOne.mockReturnValue(
        new Promise<User>((resolve) => (release = resolve)) as never,
      );
      observers.count.mockResolvedValue(1);

      const pending = runAsUser(me, () => service.getInformationCurrentUser());
      await new Promise((resolve) => setImmediate(resolve));

      // El usuario sigue en camino y la consulta de observador ya salió.
      expect(observers.count).toHaveBeenCalledTimes(1);
      release(me);
      await expect(pending).resolves.toMatchObject({
        id: 12,
        isGembaWalkObserver: true,
      });
    });

    it('el administrador usa Gemba Walk aunque no esté registrado como observador', async () => {
      const admin = buildUser({ id: 12, role: ROLE_ADMINISTRADOR });
      users.findOne.mockResolvedValue(admin);

      const user = await runAsUser(admin, () =>
        service.getInformationCurrentUser(),
      );

      expect(user.isGembaWalkObserver).toBe(true);
      expect(observers.count).not.toHaveBeenCalled();
    });

    it('incluye sus permisos especiales sobre hallazgos, nunca las listas de correos', async () => {
      const me = buildUser({ id: 12, email: 'sst@hadamexico.com' });
      users.findOne.mockResolvedValue(me);

      const user = await runAsUser(me, () =>
        service.getInformationCurrentUser(),
      );

      expect(user.evidencePermissions).toEqual({
        supervisorOverride: true,
        cancelEvidence: true,
      });
      expect(JSON.stringify(user)).not.toContain('klarios@hadamexico.com');
    });

    it('deja fuera las plantas inactivas', async () => {
      const me = buildUser({
        id: 12,
        manufacturingPlants: [
          buildManufacturingPlant({ id: 1, isActive: true }),
          buildManufacturingPlant({ id: 2, isActive: false }),
        ],
      });
      users.findOne.mockResolvedValue(me);

      const user = await runAsUser(me, () =>
        service.getInformationCurrentUser(),
      );

      expect(user.manufacturingPlants.map((p) => p.id)).toEqual([1]);
    });

    it('debe lanzar NotFoundException si el usuario en sesión ya no está activo', async () => {
      users.findOne.mockResolvedValue(null);

      await expect(
        runAsUser(buildUser({ id: 12 }), () =>
          service.getInformationCurrentUser(),
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it('sin sesión responde 401', async () => {
      await expect(
        runAsUser(null, () => service.getInformationCurrentUser()),
      ).rejects.toBeInstanceOf(UnauthorizedException);
    });
  });

  describe('update', () => {
    const existing = () =>
      buildUser({
        id: 30,
        name: 'Antes',
        email: 'antes@hallazgos.test',
        role: ROLE_SUPERVISOR,
        zones: [{ id: 1 }] as never,
        processes: [{ id: 2 }] as never,
      });
    const savedUser = () => users.save.mock.calls[0][0] as User;

    beforeEach(() => {
      users.findOne.mockResolvedValue(existing());
    });

    it('actualiza datos, rol y plantas', async () => {
      await service.update(30, {
        name: 'Después',
        email: 'despues@hallazgos.test',
        rule: ROLE_ADMINISTRADOR,
        manufacturingPlantNames: ['Tepotzotlán'],
      });

      expect(savedUser()).toMatchObject({
        id: 30,
        name: 'Después',
        email: 'despues@hallazgos.test',
        role: ROLE_ADMINISTRADOR,
        manufacturingPlants: [tepotzotlan],
      });
    });

    it.each([true, false])(
      'cambia la casilla de avisos de la planta a %s',
      async (plantNotifications) => {
        users.findOne.mockResolvedValue(
          Object.assign(existing(), {
            plantNotifications: !plantNotifications,
          }),
        );

        await service.update(30, {
          rule: ROLE_ADMINISTRADOR,
          manufacturingPlantNames: ['Tepotzotlán'],
          plantNotifications,
        });

        expect(savedUser().plantNotifications).toBe(plantNotifications);
      },
    );

    it('sin la casilla (UI anterior) conserva la preferencia actual', async () => {
      users.findOne.mockResolvedValue(
        Object.assign(existing(), { plantNotifications: false }),
      );

      await service.update(30, {
        rule: ROLE_ADMINISTRADOR,
        manufacturingPlantNames: ['Tepotzotlán'],
      });

      expect(savedUser().plantNotifications).toBe(false);
    });

    it('un supervisor conserva las zonas y procesos indicados', async () => {
      await service.update(30, {
        rule: ROLE_SUPERVISOR,
        manufacturingPlantNames: ['Tepotzotlán'],
        zoneNames: ['Tepotzotlán - Almacén'],
        processNames: ['Tepotzotlán - Producción'],
      });

      expect(savedUser()).toMatchObject({
        zones: [zone],
        processes: [process],
      });
    });

    it('en update rechaza con 404 zonas o procesos de otra planta', async () => {
      await expect(
        service.update(30, {
          rule: ROLE_SUPERVISOR,
          manufacturingPlantNames: ['Tepotzotlán'],
          zoneNames: ['Manizales - Almacén'],
        }),
      ).rejects.toThrow(
        new NotFoundException('Zona no pertenece a las plantas asignadas'),
      );
      await expect(
        service.update(30, {
          rule: ROLE_SUPERVISOR,
          manufacturingPlantNames: ['Tepotzotlán'],
          processNames: ['Manizales - Producción'],
        }),
      ).rejects.toThrow(
        new NotFoundException('Proceso no pertenece a las plantas asignadas'),
      );
      expect(users.save).not.toHaveBeenCalled();
    });

    it('si deja de ser supervisor se le quitan zonas y procesos', async () => {
      await service.update(30, {
        rule: ROLE_ADMINISTRADOR,
        manufacturingPlantNames: ['Tepotzotlán'],
        zoneNames: ['Tepotzotlán - Almacén'],
      });

      expect(savedUser()).toMatchObject({ zones: [], processes: [] });
      expect(zones.findAllByManufacturingPlantNames).not.toHaveBeenCalled();
    });

    it('en una actualización parcial conserva nombre, correo, rol, zonas y procesos omitidos', async () => {
      await service.update(30, {
        manufacturingPlantNames: ['Tepotzotlán'],
      });

      expect(savedUser()).toMatchObject({
        id: 30,
        name: 'Antes',
        email: 'antes@hallazgos.test',
        role: ROLE_SUPERVISOR,
        zones: [{ id: 1 }],
        processes: [{ id: 2 }],
        manufacturingPlants: [tepotzotlan],
      });
      expect(zones.findAllByManufacturingPlantNames).not.toHaveBeenCalled();
      expect(processes.findAllByManufacturingPlantNames).not.toHaveBeenCalled();
    });

    it('con contraseña nueva la guarda hasheada y no la expone en la respuesta', async () => {
      const result = await service.update(30, {
        rule: ROLE_ADMINISTRADOR,
        manufacturingPlantNames: ['Tepotzotlán'],
        password: 'Nueva-clave-5',
      });

      const { password } = savedUser();
      expect(password).not.toBe('Nueva-clave-5');
      await expect(argon2.verify(password, 'Nueva-clave-5')).resolves.toBe(
        true,
      );
      expect(result).not.toHaveProperty('password');
    });

    it('con contraseña nueva cierra las sesiones abiertas del usuario (sube su versión)', async () => {
      users.findOne.mockResolvedValue(
        Object.assign(existing(), { tokenVersion: 4 }),
      );

      await service.update(30, {
        rule: ROLE_ADMINISTRADOR,
        manufacturingPlantNames: ['Tepotzotlán'],
        password: 'Nueva-clave-5',
      });

      expect(savedUser().tokenVersion).toBe(5);
    });

    it('sin contraseña no toca la contraseña actual ni cierra sesiones', async () => {
      users.findOne.mockResolvedValue(
        Object.assign(existing(), { tokenVersion: 4 }),
      );

      await service.update(30, {
        rule: ROLE_ADMINISTRADOR,
        manufacturingPlantNames: ['Tepotzotlán'],
        password: '',
      });

      expect(savedUser()).not.toHaveProperty('password');
      expect(savedUser().tokenVersion).toBe(4);
    });

    it('editar desde el formulario sin contraseña conserva la actual', async () => {
      const current = await argon2.hash('Clave-actual-1');
      users.findOne.mockResolvedValue(
        buildUser({ id: 30, password: current } as never),
      );

      await service.update(
        30,
        plainToInstance(UpdateUserDto, {
          rule: ROLE_ADMINISTRADOR,
          manufacturingPlantNames: ['Tepotzotlán'],
          password: '',
        }),
      );

      expect(savedUser().password).toBe(current);
    });

    it('debe lanzar NotFoundException y no guardar si el usuario no existe', async () => {
      users.findOne.mockResolvedValue(null);

      await expect(
        service.update(30, {
          rule: ROLE_ADMINISTRADOR,
          manufacturingPlantNames: ['Tepotzotlán'],
        }),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(users.save).not.toHaveBeenCalled();
    });

    it('debe lanzar BadRequestException y no guardar si alguna planta no existe', async () => {
      plants.findAllByNames.mockResolvedValue([]);

      await expect(
        service.update(30, {
          rule: ROLE_ADMINISTRADOR,
          manufacturingPlantNames: ['Planta fantasma'],
        }),
      ).rejects.toThrow(
        new BadRequestException(
          'Plantas no encontradas o inactivas: Planta fantasma',
        ),
      );
      expect(users.save).not.toHaveBeenCalled();
    });

    it('debe lanzar BadRequestException y no guardar si se quitan todas las plantas', async () => {
      await expect(
        service.update(30, {
          rule: ROLE_ADMINISTRADOR,
          manufacturingPlantNames: [],
        }),
      ).rejects.toThrow(
        new BadRequestException('Debe asignar al menos una planta'),
      );
      expect(users.save).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('desactiva al usuario (no lo borra)', async () => {
      users.findOne.mockResolvedValue(buildUser({ id: 30 }));

      await service.remove(30);

      expect(users.save).toHaveBeenCalledWith({ id: 30, isActive: false });
      expect(users.delete).not.toHaveBeenCalled();
    });

    it('debe lanzar NotFoundException y no desactivar si el usuario no existe', async () => {
      users.findOne.mockResolvedValue(null);

      await expect(service.remove(30)).rejects.toBeInstanceOf(
        NotFoundException,
      );
      expect(users.save).not.toHaveBeenCalled();
    });
  });
});
