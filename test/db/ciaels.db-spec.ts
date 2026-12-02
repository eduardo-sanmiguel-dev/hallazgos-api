/**
 * E2E (app completa + base de pruebas): CIAEL y sus catálogos (P4).
 */
import { type ObjectLiteral } from 'typeorm';
import XlsxPopulate from 'xlsx-populate';

import { AccidentPosition } from '../../src/accident-positions/entities/accident-position.entity.js';
import { AssociatedTask } from '../../src/associated-tasks/entities/associated-task.entity.js';
import { AtAgent } from '../../src/at-agents/entities/at-agent.entity.js';
import { AtMechanism } from '../../src/at-mechanisms/entities/at-mechanism.entity.js';
import { BodyPart } from '../../src/body-parts/entities/body-part.entity.js';
import { CieDiagnosis } from '../../src/cie-diagnoses/entities/cie-diagnosis.entity.js';
import {
  Employee,
  EmployeeArea,
  EmployeePosition,
} from '../../src/employees/entities/index.js';
import { Genre } from '../../src/genres/entities/genre.entity.js';
import { Machine } from '../../src/machines/entities/machine.entity.js';
import { NatureOfEvent } from '../../src/nature-of-events/entities/nature-of-event.entity.js';
import { RiskFactor } from '../../src/risk-factors/entities/risk-factor.entity.js';
import { TypeOfInjury } from '../../src/type-of-injuries/entities/type-of-injury.entity.js';
import { TypeOfLink } from '../../src/type-of-links/entities/type-of-link.entity.js';
import { TypesOfEvent } from '../../src/types-of-events/entities/types-of-event.entity.js';
import { WorkingDay } from '../../src/working-days/entities/working-day.entity.js';
import { createE2eApp, type E2eApp } from './e2e-app.js';

/** Catálogos con su ruta; los marcados con planta se filtran por planta. */
const CATALOGS: [string, new () => ObjectLiteral, boolean][] = [
  ['/types-of-events', TypesOfEvent, false],
  ['/cie-diagnoses', CieDiagnosis, false],
  ['/body-parts', BodyPart, false],
  ['/at-agents', AtAgent, false],
  ['/type-of-injuries', TypeOfInjury, false],
  ['/at-mechanisms', AtMechanism, false],
  ['/working-days', WorkingDay, false],
  ['/type-of-links', TypeOfLink, false],
  ['/risk-factors', RiskFactor, false],
  ['/nature-of-events', NatureOfEvent, false],
  ['/accident-positions', AccidentPosition, true],
  ['/machines', Machine, true],
  ['/associated-tasks', AssociatedTask, true],
];

describe('E2E: CIAEL', () => {
  let e2e: E2eApp;
  const ids: Record<string, number> = {};
  let employee: Employee;

  beforeAll(async () => {
    e2e = await createE2eApp();
    const { tepotzotlan, manizales } = e2e.base.plants;

    for (const [path, entity, byPlant] of CATALOGS) {
      const repo = e2e.dataSource.getRepository(entity);
      const saved = await repo.save({
        name: `${path} activo`,
        ...(byPlant && { manufacturingPlants: [tepotzotlan] }),
      });
      await repo.save({ name: `${path} inactivo`, isActive: false });
      if (byPlant) {
        await repo.save({
          name: `${path} Colombia`,
          manufacturingPlants: [manizales],
        });
      }
      ids[path] = saved.id;
    }

    const area = await e2e.dataSource
      .getRepository(EmployeeArea)
      .save({ name: 'Producción' });
    const position = await e2e.dataSource
      .getRepository(EmployeePosition)
      .save({ name: 'Operador' });
    const gender = await e2e.dataSource
      .getRepository(Genre)
      .save({ name: 'Masculino' });
    // Las fechas de empleado son columnas date (texto YYYY-MM-DD).
    employee = await e2e.dataSource.getRepository(Employee).save({
      code: 789,
      name: 'Pedro Ruiz',
      birthdate: '1990-05-01' as unknown as Date,
      dateOfAdmission: '2024-01-01' as unknown as Date,
      area,
      position,
      gender,
      manufacturingPlants: [tepotzotlan],
    });
  });

  afterAll(() => e2e?.close());

  describe.each(CATALOGS)('catálogo %s', (path, _entity, byPlant) => {
    it('lista solo activos (y de la planta pedida si aplica); sin sesión 401', async () => {
      const res = await e2e
        .call(
          'get',
          byPlant ? `${path}?manufacturingPlantId=1` : path,
          e2e.tokens.general,
        )
        .expect(200);

      expect(res.body.map(({ name }) => name)).toEqual([`${path} activo`]);
      await e2e.call('get', path).expect(401);
    });
  });

  const ciael = () => ({
    manufacturingPlantId: e2e.base.plants.tepotzotlan.id,
    typeOfEventId: ids['/types-of-events'],
    description: 'Golpe en la mano con herramienta',
    employeeId: employee.id,
    eventDate: '2026-03-15',
    cieDiagnosisId: ids['/cie-diagnoses'],
    daysOfDisability: 2,
    accidentPositionId: ids['/accident-positions'],
    zoneId: e2e.base.zone.id,
    bodyPartId: ids['/body-parts'],
    atAgentId: ids['/at-agents'],
    typeOfInjuryId: ids['/type-of-injuries'],
    atMechanismId: ids['/at-mechanisms'],
    workingDayId: ids['/working-days'],
    timeWorked: 4,
    usualWork: true,
    typeOfLinkId: ids['/type-of-links'],
    isDeath: false,
    machineId: ids['/machines'],
    isInside: true,
    associatedTaskId: ids['/associated-tasks'],
    areaLeaderId: e2e.base.users.supervisor.id,
    riskFactorId: ids['/risk-factors'],
    natureOfEventsId: ids['/nature-of-events'],
  });

  it('registra un accidente y lo devuelve con sus catálogos', async () => {
    const res = await e2e
      .call('post', '/ciaels', e2e.tokens.admin)
      .send(ciael())
      .expect(201);

    expect(res.body).toMatchObject({
      description: 'Golpe en la mano con herramienta',
      eventDate: '2026-03-15',
      atAgent: { name: '/at-agents activo' },
      bodyPart: { name: '/body-parts activo' },
      employee: { name: 'Pedro Ruiz' },
    });

    const one = await e2e
      .call('get', `/ciaels/${res.body.id}`, e2e.tokens.admin)
      .expect(200);
    expect(one.body.id).toBe(res.body.id);
  });

  it('con una máquina nueva por nombre la crea', async () => {
    const { machineId: _omit, ...withoutMachine } = ciael();

    const res = await e2e
      .call('post', '/ciaels', e2e.tokens.admin)
      .send({ ...withoutMachine, machineName: 'Prensa nueva' })
      .expect(201);

    expect(res.body.machine.name).toBe('Prensa nueva');
  });

  it('sin máquina responde 400 y con un catálogo inactivo 404', async () => {
    const { machineId: _omit, ...withoutMachine } = ciael();
    await e2e
      .call('post', '/ciaels', e2e.tokens.admin)
      .send(withoutMachine)
      .expect(400);

    const [inactive] = await e2e.dataSource
      .getRepository(AtAgent)
      .findBy({ isActive: false });
    await e2e
      .call('post', '/ciaels', e2e.tokens.admin)
      .send({ ...ciael(), atAgentId: inactive.id })
      .expect(404, /Agente AT #\d+ no encontrado/);
  });

  it('lista paginada con filtros y descarga Excel', async () => {
    const list = await e2e
      .call(
        'get',
        '/ciaels?page=1&limit=10&employee=Pedro&startDate=2026-01-01',
        e2e.tokens.admin,
      )
      .expect(200);
    expect(list.body.count).toBeGreaterThanOrEqual(1);

    const excel = await e2e
      .call('get', '/ciaels/download/excel', e2e.tokens.admin)
      .expect(200);
    expect(excel.headers['content-disposition']).toContain('.xlsx');
  });

  it('solo administradores: General y Supervisor reciben 403', async () => {
    for (const token of [e2e.tokens.general, e2e.tokens.supervisor]) {
      await e2e.call('get', '/ciaels', token).expect(403);
      await e2e.call('post', '/ciaels', token).send(ciael()).expect(403);
    }
  });

  describe('solo dentro de las plantas del usuario', () => {
    let record: number;
    // Administradores de una sola planta (CIAEL es solo de administradores).
    let adminTepotzotlan: string;
    let adminColombia: string;

    beforeAll(async () => {
      adminTepotzotlan = await e2e.sessionsFor.adminTepotzotlan();
      adminColombia = await e2e.sessionsFor.adminColombia();
      const res = await e2e
        .call('post', '/ciaels', adminTepotzotlan)
        .send(ciael())
        .expect(201);
      record = res.body.id;
    });

    /** Colaborador del primer renglón de datos del Excel descargado. */
    const firstExcelEmployee = async (token: string) => {
      const excel = await e2e
        .call('get', '/ciaels/download/excel', token)
        .buffer(true)
        .parse((res, done) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => done(null, Buffer.concat(chunks)));
        })
        .expect(200);
      const workbook = await XlsxPopulate.fromDataAsync(excel.body as Buffer);
      return workbook.sheet('Registro').cell('D9').value();
    };

    it('un usuario de otra planta no lo ve en el listado, por id ni en el Excel', async () => {
      const token = adminColombia;

      const list = await e2e.call('get', '/ciaels', token).expect(200);
      expect(list.body).toEqual({ data: [], count: 0 });
      await e2e.call('get', `/ciaels/${record}`, token).expect(404);
      await e2e
        .call(
          'get',
          `/ciaels?manufacturingPlantId=${e2e.base.plants.tepotzotlan.id}`,
          token,
        )
        .expect(404, /Planta no encontrada/);

      expect(await firstExcelEmployee(token)).toBeUndefined();
      // Control: un usuario de la planta sí lo recibe en ese renglón.
      expect(await firstExcelEmployee(adminTepotzotlan)).toBe('Pedro Ruiz');
    });

    it('quien tiene ambas plantas filtra por cada una', async () => {
      const byPlant = (plantId: number) =>
        e2e
          .call(
            'get',
            `/ciaels?manufacturingPlantId=${plantId}`,
            e2e.tokens.admin,
          )
          .expect(200);

      const tepotzotlan = await byPlant(e2e.base.plants.tepotzotlan.id);
      expect(tepotzotlan.body.data.map(({ id }) => id)).toContain(record);
      const manizales = await byPlant(e2e.base.plants.manizales.id);
      expect(manizales.body.count).toBe(0);
    });

    it('no registra en una planta ajena ni con colaborador, zona o líder de otra planta', async () => {
      const { tepotzotlan, manizales } = e2e.base.plants;
      const colombia = adminColombia;

      await e2e
        .call('post', '/ciaels', colombia)
        .send({ ...ciael(), manufacturingPlantId: tepotzotlan.id })
        .expect(404, /Planta no encontrada/);

      const inManizales = { ...ciael(), manufacturingPlantId: manizales.id };
      await e2e
        .call('post', '/ciaels', colombia)
        .send(inManizales)
        .expect(404, /Colaborador #\d+ no encontrado/);

      const employeeCo = await e2e.dataSource.getRepository(Employee).save({
        code: 790,
        name: 'Ana Colombia',
        manufacturingPlants: [manizales],
      });
      await e2e
        .call('post', '/ciaels', colombia)
        .send({ ...inManizales, employeeId: employeeCo.id })
        .expect(404, /Zona #\d+ no encontrada/);

      await e2e
        .call('post', '/ciaels', colombia)
        .send({
          ...inManizales,
          employeeId: employeeCo.id,
          zoneId: e2e.base.zoneColombia.id,
        })
        .expect(404, /Líder de área #\d+ no encontrado/);

      await e2e
        .call('post', '/ciaels', colombia)
        .send({
          ...inManizales,
          employeeId: employeeCo.id,
          zoneId: e2e.base.zoneColombia.id,
          areaLeaderId: e2e.base.users.generalColombia.id,
          managerId: e2e.base.users.supervisor.id,
        })
        .expect(404, /Gestor en turno #\d+ no encontrado/);
    });
  });

  it('un registro inexistente responde 404 y filtros inválidos 400', async () => {
    await e2e.call('get', '/ciaels/99999', e2e.tokens.admin).expect(404);
    await e2e
      .call('get', '/ciaels?startDate=15/03/2026', e2e.tokens.admin)
      .expect(400);
  });
});
