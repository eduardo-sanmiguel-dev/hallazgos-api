import { RequestMethod, type Type } from '@nestjs/common';
import { PATH_METADATA, METHOD_METADATA } from '@nestjs/common/constants';
import {
  buildUser,
  buildSupervisor,
  buildAdmin,
  createHttpTestApp,
  mockProvider,
} from '../test/utils/index.js';
import { EPP_USER_EMAILS } from './epps/epp-access.js';
const controllers: Type<unknown>[] = [
  require('./manufacturing-plants/manufacturing-plants.controller.js')
    .ManufacturingPlantsController,
  require('./main-types/main-types.controller.js').MainTypesController,
  require('./secondary-types/secondary-types.controller.js')
    .SecondaryTypesController,
  require('./zones/zones.controller.js').ZonesController,
  require('./processes/processes.controller.js').ProcessesController,
  require('./areas/areas.controller.js').AreasController,
  require('./machines/machines.controller.js').MachinesController,
  require('./rules-of-life/rules-of-life.controller.js').RulesOfLifeController,
  require('./risk-factors/risk-factors.controller.js').RiskFactorsController,
  require('./working-days/working-days.controller.js').WorkingDaysController,
  require('./countries/countries.controller.js').CountriesController,
  require('./accident-positions/accident-positions.controller.js')
    .AccidentPositionsController,
  require('./associated-tasks/associated-tasks.controller.js')
    .AssociatedTasksController,
  require('./at-agents/at-agents.controller.js').AtAgentsController,
  require('./at-mechanisms/at-mechanisms.controller.js').AtMechanismsController,
  require('./body-parts/body-parts.controller.js').BodyPartsController,
  require('./cie-diagnoses/cie-diagnoses.controller.js').CieDiagnosesController,
  require('./genres/genres.controller.js').GenresController,
  require('./nature-of-events/nature-of-events.controller.js')
    .NatureOfEventsController,
  require('./type-of-injuries/type-of-injuries.controller.js')
    .TypeOfInjuriesController,
  require('./type-of-links/type-of-links.controller.js').TypeOfLinksController,
  require('./types-of-events/types-of-events.controller.js')
    .TypesOfEventsController,
  require('./safety-data-files/safety-data-files.controller.js')
    .SafetyDataFilesController,
  // Operativos: en la UI solo los ve el administrador.
  require('./employees/employees.controller.js').EmployeesController,
  require('./equipments/equipments.controller.js').EquipmentsController,
  require('./emergency-teams/emergency-teams.controller.js')
    .EmergencyTeamsController,
  require('./ics/ics.controller.js').IcsController,
  require('./ciaels/ciaels.controller.js').CiaelsController,
];

/** Administrador o correo de EPP_USER_EMAILS (ver EppAccessGuard). */
const eppControllers: Type<unknown>[] = [
  require('./epps/epps.controller.js').EppsController,
  require('./extinguisher-inspections/extinguisher-inspections.controller.js')
    .ExtinguisherInspectionsController,
];

/** Rutas de escritura (POST, PATCH, DELETE, PUT) del controller, con ids de ejemplo. */
const writeRoutes = (Controller: Type<unknown>) => {
  const prefix = Reflect.getMetadata(PATH_METADATA, Controller);
  return Object.getOwnPropertyNames(Controller.prototype).flatMap((name) => {
    const verb = Reflect.getMetadata(
      METHOD_METADATA,
      Controller.prototype[name],
    );
    if (
      ![
        RequestMethod.POST,
        RequestMethod.PATCH,
        RequestMethod.DELETE,
        RequestMethod.PUT,
      ].includes(verb)
    )
      return [];
    const route = (
      '/' +
      prefix +
      '/' +
      Reflect.getMetadata(PATH_METADATA, Controller.prototype[name])
    )
      .replace(/\/+/g, '/')
      .replace(/:[^/]+/g, '1');
    return [{ verb: RequestMethod[verb].toLowerCase(), route }];
  });
};

describe.each(eppControllers)('Permisos de escritura EPP: %p', (Controller) => {
  it('rechaza General y Supervisor; acepta al administrador y al correo de EPP', async () => {
    const Service = Reflect.getMetadata('design:paramtypes', Controller)[0];
    const http = await createHttpTestApp({
      controllers: [Controller],
      providers: [mockProvider(Service)],
      user: buildUser(),
    });
    try {
      const routes = writeRoutes(Controller);
      expect(routes.length).toBeGreaterThan(0);
      for (const { verb, route } of routes) {
        for (const user of [buildUser(), buildSupervisor()]) {
          http.setUser(user);
          await http.http()[verb](route).send({}).expect(403);
        }
        for (const user of [
          buildAdmin(),
          buildUser({ email: EPP_USER_EMAILS[0] }),
        ]) {
          http.setUser(user);
          const response = await http.http()[verb](route).send({});
          expect([401, 403]).not.toContain(response.status);
        }
      }
    } finally {
      await http.close();
    }
  });
});

it('el correo de EPP no puede escribir en los módulos solo de administrador', async () => {
  const {
    EmployeesController,
  } = require('./employees/employees.controller.js');
  const Service = Reflect.getMetadata(
    'design:paramtypes',
    EmployeesController,
  )[0];
  const http = await createHttpTestApp({
    controllers: [EmployeesController],
    providers: [mockProvider(Service)],
    user: buildUser({ email: EPP_USER_EMAILS[0] }),
  });
  try {
    await http.http().post('/employees').send({}).expect(403);
  } finally {
    await http.close();
  }
});
describe.each(controllers)('Permisos de escritura: %p', (Controller) => {
  it('rechaza General y Supervisor en cada ruta de escritura', async () => {
    const Service = Reflect.getMetadata('design:paramtypes', Controller)[0];
    const http = await createHttpTestApp({
      controllers: [Controller],
      providers: [mockProvider(Service)],
      user: buildUser(),
    });
    try {
      const prefix = Reflect.getMetadata(PATH_METADATA, Controller);
      for (const name of Object.getOwnPropertyNames(Controller.prototype)) {
        const method = Controller.prototype[name];
        const verb = Reflect.getMetadata(METHOD_METADATA, method);
        if (
          ![
            RequestMethod.POST,
            RequestMethod.PATCH,
            RequestMethod.DELETE,
            RequestMethod.PUT,
          ].includes(verb)
        )
          continue;
        const route = (
          '/' +
          prefix +
          '/' +
          Reflect.getMetadata(PATH_METADATA, method)
        )
          .replace(/\/+/g, '/')
          .replace(/:[^/]+/g, '1');
        for (const user of [buildUser(), buildSupervisor()]) {
          http.setUser(user);
          await http
            .http()
            [RequestMethod[verb].toLowerCase()](route)
            .send({})
            .expect(403);
        }
        http.setUser(buildAdmin());
        const response = await http
          .http()
          [RequestMethod[verb].toLowerCase()](route)
          .send({});
        expect([401, 403]).not.toContain(response.status);
      }
    } finally {
      await http.close();
    }
  });
});
