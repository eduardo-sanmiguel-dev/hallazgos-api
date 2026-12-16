import { BadRequestException, NotFoundException } from '@nestjs/common';
import { FindOperator, In, type ObjectLiteral } from 'typeorm';

import {
  buildManufacturingPlant,
  buildUser,
  createServiceTestingModule,
  type RepositoryMock,
  runAsUser,
} from '../../test/utils/index.js';
import { AccidentPosition } from '../accident-positions/entities/accident-position.entity.js';
import { Area } from '../areas/entities/area.entity.js';
import { AssociatedTask } from '../associated-tasks/entities/associated-task.entity.js';
import { AtAgent } from '../at-agents/entities/at-agent.entity.js';
import { AtMechanism } from '../at-mechanisms/entities/at-mechanism.entity.js';
import { BodyPart } from '../body-parts/entities/body-part.entity.js';
import { CieDiagnosis } from '../cie-diagnoses/entities/cie-diagnosis.entity.js';
import { Country } from '../countries/entities/country.entity.js';
import { Employee, EmployeeArea } from '../employees/entities/index.js';
import { Genre } from '../genres/entities/genre.entity.js';
import { Machine } from '../machines/entities/machine.entity.js';
import { ManufacturingPlant } from '../manufacturing-plants/entities/manufacturing-plant.entity.js';
import { NatureOfEvent } from '../nature-of-events/entities/nature-of-event.entity.js';
import { RiskFactor } from '../risk-factors/entities/risk-factor.entity.js';
import { TypeOfInjury } from '../type-of-injuries/entities/type-of-injury.entity.js';
import { TypeOfLink } from '../type-of-links/entities/type-of-link.entity.js';
import { TypesOfEvent } from '../types-of-events/entities/types-of-event.entity.js';
import { User } from '../users/entities/user.entity.js';
import { WorkingDay } from '../working-days/entities/working-day.entity.js';
import { Zone } from '../zones/entities/zone.entity.js';
import { Ciael } from './entities/ciael.entity.js';
import { CiaelsService } from './ciaels.service.js';

/**
 * Catálogos que create valida (todos deben existir y estar activos) y el
 * mensaje del 404, con el id del dto de abajo.
 */
const CATALOGS = {
  manufacturingPlantId: [ManufacturingPlant, 'Planta #1 no encontrada'],
  typeOfEventId: [TypesOfEvent, 'Tipo de evento #2 no encontrado'],
  employeeId: [Employee, 'Colaborador #3 no encontrado'],
  cieDiagnosisId: [CieDiagnosis, 'Diagnóstico CIE #4 no encontrado'],
  zoneId: [Zone, 'Zona #6 no encontrada'],
  bodyPartId: [BodyPart, 'Parte del cuerpo #7 no encontrada'],
  atAgentId: [AtAgent, 'Agente AT #8 no encontrado'],
  typeOfInjuryId: [TypeOfInjury, 'Tipo de lesión #9 no encontrado'],
  atMechanismId: [AtMechanism, 'Mecanismo del AT #10 no encontrado'],
  workingDayId: [WorkingDay, 'Jornada #11 no encontrada'],
  typeOfLinkId: [TypeOfLink, 'Tipo de vinculación #12 no encontrado'],
  accidentPositionId: [AccidentPosition, 'Cargo #5 no encontrado'],
  associatedTaskId: [AssociatedTask, 'Tarea asociada #14 no encontrada'],
  riskFactorId: [RiskFactor, 'Factor de riesgo #16 no encontrado'],
  natureOfEventsId: [NatureOfEvent, 'Naturaleza del evento #17 no encontrada'],
} as const;

describe('CiaelsService', () => {
  let service: CiaelsService;
  let repo: <E extends ObjectLiteral>(entity: new () => E) => RepositoryMock<E>;
  let ciaels: RepositoryMock<Ciael>;

  // Usuario de las plantas 1 y 4; el dto registra en la 1.
  const creator = buildUser({
    id: 10,
    manufacturingPlants: [
      buildManufacturingPlant({ id: 1 }),
      buildManufacturingPlant({ id: 4 }),
    ],
  });
  const asCreator = <T>(fn: () => T) => runAsUser(creator, fn);

  const dto = {
    manufacturingPlantId: 1,
    typeOfEventId: 2,
    description: 'Golpe en mano',
    employeeId: 3,
    eventDate: new Date('2026-10-01'),
    cieDiagnosisId: 4,
    daysOfDisability: 2,
    accidentPositionId: 5,
    zoneId: 6,
    bodyPartId: 7,
    atAgentId: 8,
    typeOfInjuryId: 9,
    atMechanismId: 10,
    workingDayId: 11,
    timeWorked: 4,
    usualWork: true,
    typeOfLinkId: 12,
    isDeath: false,
    machineId: 13,
    isInside: true,
    associatedTaskId: 14,
    areaLeaderId: 15,
    riskFactorId: 16,
    natureOfEventsId: 17,
  };

  beforeEach(async () => {
    const testing = await createServiceTestingModule(CiaelsService, {
      repositories: [
        Ciael,
        Area,
        AtAgent,
        ManufacturingPlant,
        TypesOfEvent,
        Employee,
        CieDiagnosis,
        Zone,
        BodyPart,
        TypeOfInjury,
        AtMechanism,
        WorkingDay,
        TypeOfLink,
        AccidentPosition,
        Machine,
        AssociatedTask,
        User,
        RiskFactor,
        NatureOfEvent,
        Country,
        Genre,
        EmployeeArea,
      ],
    });
    service = testing.service;
    repo = testing.repository;
    ciaels = repo(Ciael);

    // Cada catálogo encuentra el registro pedido (activo).
    for (const entity of [
      ...Object.values(CATALOGS).map(([e]) => e),
      Machine,
      User,
    ]) {
      repo(entity as new () => ObjectLiteral).findOne.mockImplementation(
        async ({ where }) => ({ id: (where as { id: number }).id, name: 'x' }),
      );
    }
    repo(Employee).findOne.mockResolvedValue({
      id: 3,
      dateOfAdmission: new Date(
        new Date().getFullYear() - 2,
        new Date().getMonth(),
        1,
      ),
    } as Employee);
    ciaels.save.mockImplementation(async (c) => ({ id: 99, ...c }) as never);
    ciaels.findOne.mockImplementation(
      async ({ where }) => ({ ...(where as object) }) as never,
    );
    Object.assign(ciaels, {
      manager: {
        transaction: jest.fn(
          async (work: (managerTx: unknown) => Promise<unknown>) =>
            work({
              getRepository: (entity: new () => ObjectLiteral) => repo(entity),
            }),
        ),
      },
    });
  });

  const create = (body: object = dto) =>
    asCreator(() => service.create(body as never));

  describe('create: solo dentro de las plantas de quien registra', () => {
    it('en una planta ajena responde 404 sin consultar ni guardar nada', async () => {
      await expect(create({ ...dto, manufacturingPlantId: 2 })).rejects.toThrow(
        new NotFoundException('Planta no encontrada'),
      );
      expect(repo(ManufacturingPlant).findOne).not.toHaveBeenCalled();
      expect(ciaels.save).not.toHaveBeenCalled();
    });

    it('el colaborador y la zona deben ser de la planta del registro', async () => {
      await create();

      expect(repo(Employee).findOne).toHaveBeenCalledWith({
        where: { id: 3, isActive: true, manufacturingPlants: { id: 1 } },
      });
      expect(repo(Zone).findOne).toHaveBeenCalledWith({
        where: { id: 6, isActive: true, manufacturingPlant: { id: 1 } },
      });
    });

    it('el líder de área y el gestor deben ser usuarios de las plantas de quien registra', async () => {
      await create({ ...dto, managerId: 20 });

      const ownPlants = { id: In([1, 4]) };
      expect(repo(User).findOne).toHaveBeenNthCalledWith(1, {
        where: { id: 15, isActive: true, manufacturingPlants: ownPlants },
      });
      expect(repo(User).findOne).toHaveBeenNthCalledWith(2, {
        where: { id: 20, isActive: true, manufacturingPlants: ownPlants },
      });
    });
  });

  describe('create', () => {
    it('guarda el registro con sus catálogos, quien lo crea y la antigüedad en meses', async () => {
      await expect(create()).resolves.toMatchObject({ id: 99 });

      const saved = ciaels.save.mock.calls[0][0] as Record<string, unknown>;
      expect(saved).toMatchObject({
        description: 'Golpe en mano',
        daysOfDisability: 2,
        usualWork: true,
        isDeath: false,
        isInside: true,
        monthsOfSeniority: 24,
        createdBy: expect.objectContaining({ id: creator.id }),
        atAgent: { id: 8, name: 'x' },
        machine: { id: 13, name: 'x' },
        areaLeader: { id: 15, name: 'x' },
      });
      expect(saved).not.toHaveProperty('manager');
    });

    it('valida el agente en su propio catálogo (antes usaba el de partes del cuerpo)', async () => {
      await create();

      expect(repo(AtAgent).findOne).toHaveBeenCalledWith({
        where: { id: 8, isActive: true },
      });
      expect(repo(BodyPart).findOne).toHaveBeenCalledTimes(1);
    });

    it.each(Object.entries(CATALOGS))(
      'si no existe %s responde 404 en español sin guardar',
      async (_field, [entity, message]) => {
        repo(entity as new () => ObjectLiteral).findOne.mockResolvedValue(null);

        await expect(create()).rejects.toThrow(new NotFoundException(message));
        expect(ciaels.save).not.toHaveBeenCalled();
      },
    );

    it('sin máquina (ni id ni nombre) responde 400 (antes 404)', async () => {
      const { machineId: _omit, ...withoutMachine } = dto;

      await expect(create(withoutMachine)).rejects.toThrow(
        new BadRequestException('Selecciona la máquina o equipo.'),
      );
    });

    it('una máquina inexistente responde 404', async () => {
      repo(Machine).findOne.mockResolvedValue(null);

      await expect(create()).rejects.toThrow(
        new NotFoundException('Máquina o equipo #13 no encontrado'),
      );
    });

    it('con nombre de máquina nueva la crea', async () => {
      const { machineId: _omit, ...withName } = dto;
      repo(Machine).save.mockResolvedValue({
        id: 70,
        name: 'Prensa',
      } as Machine);

      await create({ ...withName, machineName: 'Prensa' });

      expect(repo(Machine).save).toHaveBeenCalledWith({ name: 'Prensa' });
      expect(ciaels.save.mock.calls[0][0]).toMatchObject({
        machine: { id: 70, name: 'Prensa' },
      });
    });

    it('si falla un catálogo posterior no crea la máquina nueva (sin huérfanos)', async () => {
      const { machineId: _omit, ...withName } = dto;
      repo(AssociatedTask).findOne.mockResolvedValue(null);

      await expect(
        create({ ...withName, machineName: 'Prensa' }),
      ).rejects.toThrow(
        new NotFoundException('Tarea asociada #14 no encontrada'),
      );
      expect(repo(Machine).save).not.toHaveBeenCalled();
      expect(ciaels.save).not.toHaveBeenCalled();
    });

    it('el líder de área debe existir', async () => {
      repo(User).findOne.mockResolvedValue(null);

      await expect(create()).rejects.toThrow(
        new NotFoundException('Líder de área #15 no encontrado'),
      );
    });

    it('con gerente lo valida y lo guarda', async () => {
      await create({ ...dto, managerId: 20 });

      expect(ciaels.save.mock.calls[0][0]).toMatchObject({
        manager: { id: 20, name: 'x' },
      });
    });

    it('un gerente inexistente responde 404', async () => {
      repo(User).findOne.mockImplementation(async ({ where }) =>
        (where as { id: number }).id === 20 ? null : ({ id: 15 } as User),
      );

      await expect(create({ ...dto, managerId: 20 })).rejects.toThrow(
        new NotFoundException('Gestor en turno #20 no encontrado'),
      );
    });

    it('sin días de incapacidad ni fecha de ingreso no los guarda', async () => {
      repo(Employee).findOne.mockResolvedValue({ id: 3 } as Employee);

      await create({ ...dto, daysOfDisability: undefined });

      const saved = ciaels.save.mock.calls[0][0] as Record<string, unknown>;
      expect(saved).not.toHaveProperty('daysOfDisability');
      expect(saved.monthsOfSeniority).toBeNull();
    });
  });

  describe('listados y filtros', () => {
    const whereOf = (mock: { mock: { calls: unknown[][] } }) =>
      (mock.mock.calls[0][0] as { where: Record<string, unknown>[] }).where;

    it('sin filtros consulta las plantas del usuario, del más reciente al más antiguo', async () => {
      await asCreator(() => service.findAll());

      expect(whereOf(ciaels.find)).toEqual([
        { manufacturingPlant: { id: In([1, 4]) } },
      ]);
      expect(ciaels.find.mock.calls[0][0].order).toEqual({
        createdAt: 'DESC',
        id: 'DESC',
      });
    });

    it.each<[string, () => Promise<unknown>]>([
      ['el listado', () => service.findAll({ manufacturingPlantId: 2 })],
      [
        'el paginado',
        () => service.findAllPaginated({ manufacturingPlantId: 2 }),
      ],
    ])(
      'pedir una planta ajena en %s responde 404 sin consultar',
      async (_case, call) => {
        await expect(asCreator(call)).rejects.toThrow(
          new NotFoundException('Planta no encontrada'),
        );
        expect(ciaels.find).not.toHaveBeenCalled();
        expect(ciaels.findAndCount).not.toHaveBeenCalled();
      },
    );

    it('filtra por planta, tipo de evento, zona y rango de fechas', async () => {
      await asCreator(() =>
        service.findAll({
          manufacturingPlantId: 4,
          typeOfEventId: 2,
          zoneId: 3,
          startDate: '2026-01-01',
          endDate: '2026-12-31',
        }),
      );

      const [where] = whereOf(ciaels.find);
      expect(where).toMatchObject({
        manufacturingPlant: { id: 4 },
        typeOfEvent: { id: 2 },
        zone: { id: 3 },
      });
      const eventDate = where.eventDate as FindOperator<unknown>;
      expect(eventDate.getSql('d')).toBe('d >= :startDate AND d <= :endDate');
      expect(eventDate.objectLiteralParameters).toEqual({
        startDate: '2026-01-01',
        endDate: '2026-12-31',
      });
    });

    it('solo fecha final compara hasta ese día', async () => {
      await asCreator(() => service.findAll({ endDate: '2026-12-31' }));

      const eventDate = whereOf(ciaels.find)[0]
        .eventDate as FindOperator<unknown>;
      expect(eventDate.getSql('d')).toBe('d <= :endDate');
    });

    it('buscar colaborador busca por nombre o por número, ambos dentro de las plantas del usuario', async () => {
      await asCreator(() => service.findAll({ employee: '  Ana ' }));

      const [byName, byCode] = whereOf(ciaels.find) as {
        manufacturingPlant: unknown;
        employee: { name?: FindOperator<string>; code?: FindOperator<string> };
      }[];
      expect(byName.manufacturingPlant).toEqual({ id: In([1, 4]) });
      expect(byCode.manufacturingPlant).toEqual({ id: In([1, 4]) });
      expect(byName.employee.name.value).toBe('%Ana%');
      expect(byCode.employee.code.getSql('c')).toBe(
        'CAST(c AS TEXT) ILIKE :code',
      );
      expect(byCode.employee.code.objectLiteralParameters).toEqual({
        code: '%Ana%',
      });
    });

    it('paginado aplica skip/take y devuelve el total', async () => {
      ciaels.findAndCount.mockResolvedValue([[{ id: 1 }] as never, 31]);

      await expect(
        asCreator(() => service.findAllPaginated({ page: 3, limit: 10 })),
      ).resolves.toEqual({ data: [{ id: 1 }], count: 31 });
      expect(ciaels.findAndCount.mock.calls[0][0]).toMatchObject({
        take: 10,
        skip: 20,
      });
    });

    it('paginado con limit -1 (o sin límite) devuelve todo lo de sus plantas', async () => {
      await asCreator(() => service.findAllPaginated({}));

      expect(ciaels.findAndCount.mock.calls[0][0]).not.toHaveProperty('take');
      expect(whereOf(ciaels.findAndCount)).toEqual([
        { manufacturingPlant: { id: In([1, 4]) } },
      ]);
    });

    it('paginado ordena por la columna pedida, incluso de una relación anidada', async () => {
      await asCreator(() =>
        service.findAllPaginated({ orderBy: 'area', order: 'desc' }),
      );

      expect(ciaels.findAndCount.mock.calls[0][0].order).toEqual({
        zone: { area: { name: { direction: 'DESC', nulls: 'LAST' } } },
        id: 'DESC',
      });
    });
  });

  describe('findOne', () => {
    it('devuelve el registro buscándolo solo en las plantas del usuario', async () => {
      await expect(asCreator(() => service.findOne(5))).resolves.toMatchObject({
        id: 5,
      });
      expect(ciaels.findOne.mock.calls[0][0].where).toEqual({
        id: 5,
        manufacturingPlant: { id: In([1, 4]) },
      });
    });

    it('uno inexistente o de otra planta responde 404 (antes 200 sin cuerpo)', async () => {
      ciaels.findOne.mockResolvedValue(null);

      await expect(asCreator(() => service.findOne(5))).rejects.toThrow(
        new NotFoundException('Registro CIAEL #5 no encontrado'),
      );
    });
  });

  it('getPlantMx busca la planta de Tepotzotlán', async () => {
    await service.getPlantMx();

    expect(repo(ManufacturingPlant).find).toHaveBeenCalledWith({
      where: { name: 'Tepotzotlán' },
    });
  });
});
