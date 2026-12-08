/**
 * Integración del dashboard contra la base de pruebas: el SQL de
 * dashboard.service se ejecuta de verdad (app completa, vía HTTP).
 *
 * Datos (planta 1 = Tepotzotlán, planta 2 = Manizales):
 * - Tepotzotlán: 2 abiertos, 1 en progreso, 1 cerrado y 1 cancelado.
 * - Manizales: 1 abierto (sirve para detectar fugas entre plantas).
 */
import * as argon2 from 'argon2';

import { AccidentRate } from '../../src/dashboard/entities/accident-rate.entity.js';
import { Evidence } from '../../src/evidences/entities/evidence.entity.js';
import { MainType } from '../../src/main-types/entities/main-type.entity.js';
import { User } from '../../src/users/entities/user.entity.js';
import { createE2eApp, type E2eApp } from './e2e-app.js';
import { saveEvidence, STATUSES, TEST_PASSWORD } from './fixtures.js';

const DAY = 24 * 60 * 60 * 1000;
const ddmmyyyy = (date: Date) =>
  [date.getDate(), date.getMonth() + 1, date.getFullYear()]
    .map((part, i) => String(part).padStart(i === 2 ? 4 : 2, '0'))
    .join('/');

describe('Integración: dashboard', () => {
  let e2e: E2eApp;
  const now = new Date();
  const range = {
    startDate: ddmmyyyy(new Date(now.getTime() - 60 * DAY)),
    endDate: ddmmyyyy(now),
  };

  beforeAll(async () => {
    e2e = await createE2eApp();
    const { dataSource, base } = e2e;
    const at = (daysAgo: number) => new Date(now.getTime() - daysAgo * DAY);

    await saveEvidence(dataSource, base, { createdAt: at(0) });
    await saveEvidence(dataSource, base, {
      createdAt: at(40),
      priorityDays: 2,
    });
    await saveEvidence(dataSource, base, {
      status: STATUSES.inProgress,
      createdAt: at(0),
      startProcessDate: at(0),
    });
    await saveEvidence(dataSource, base, {
      status: STATUSES.closed,
      createdAt: at(3),
      solutionDate: at(1),
      priorityDays: 8,
    });
    await saveEvidence(dataSource, base, {
      status: STATUSES.cancelled,
      isActive: false,
      createdAt: at(0),
    });
    await saveEvidence(dataSource, base, {
      manufacturingPlant: base.plants.manizales,
      zone: base.zoneColombia,
      process: base.processColombia,
      user: base.users.generalColombia,
      supervisors: [],
      responsibles: [],
      createdAt: at(0),
    });
  });

  afterAll(() => e2e?.close());

  const get = (path: string, token = e2e.tokens.general) =>
    e2e.call('get', `/dashboard/${path}`, token).expect(200);
  const filters = (extra: Record<string, string> = {}) =>
    new URLSearchParams({
      manufacturingPlantId: '1',
      ...range,
      ...extra,
    }).toString();

  describe('valores', () => {
    it('global-summary cuenta los hallazgos de la planta por estado', async () => {
      const { body } = await get('global-summary?manufacturingPlantId=1');

      expect(body).toMatchObject({ planta: 'Tepotzotlán' });
      expect(Number(body.total)).toBe(5);
      expect(Number(body.abiertas)).toBe(2);
      expect(Number(body.cerradas)).toBe(1);
      expect(Number(body.canceladas)).toBe(1);
      expect(Number(body.pct_resolucion_historica)).toBe(20);
    });

    it('status-by-filters agrupa por estado en el rango', async () => {
      const { body } = await get(`status-by-filters?${filters()}`);

      expect(body.total).toBe(5);
      expect(body.seriesData).toEqual([
        { name: 'Abierto', y: 2 },
        { name: 'En progreso', y: 1 },
        { name: 'Cerrado', y: 1 },
        { name: 'Cancelado', y: 1 },
      ]);
    });

    it('filtra estatus individuales, multiples y vacios', async () => {
      for (const [states, total] of [
        ['Cerrado', 1],
        ['Abierto,En progreso', 3],
        ['', 5],
      ] as const) {
        const { body } = await get(`status-by-filters?${filters({ states })}`);
        expect(body.total).toBe(total);
        if (states) {
          expect(
            body.seriesData
              .filter(({ y }) => y > 0)
              .map(({ name }) => name)
              .sort(),
          ).toEqual(states.split(',').sort());
        }
      }
    });

    it('status-by-filters cuenta también el periodo anterior de igual duración', async () => {
      // Un inicio que no sea día 1 (con día 1 se compara contra el mes
      // anterior): el anterior son los 26 días previos, con el abierto de
      // hace 40 días.
      const days = new Date(now.getTime() - 25 * DAY).getDate() === 1 ? 27 : 26;
      const startDate = ddmmyyyy(new Date(now.getTime() - (days - 1) * DAY));
      const { body } = await get(
        `status-by-filters?${filters({ startDate, endDate: ddmmyyyy(now) })}`,
      );

      expect(body.total).toBe(4);
      expect(body.periodo.actual.hasta).toBe(now.toLocaleDateString('en-CA'));
      expect(body.anterior.total).toBe(1);
      expect(body.anterior.seriesData).toContainEqual({
        name: 'Abierto',
        y: 1,
      });
    });

    // Mismo mapeo que la UI y los correos: 2 días es Inmediato (Crítico) y
    // 8 días es Corto plazo (Alto). Antes el dashboard los tenía al revés.
    it('priority-intervention-by-filters etiqueta los plazos como la UI', async () => {
      const { body } = await get(
        `priority-intervention-by-filters?${filters()}`,
      );

      expect(
        body.seriesData.map(({ name, days, y }) => ({ name, days, y })),
      ).toEqual([
        { name: 'Inmediato', days: 2, y: 1 },
        { name: 'Corto plazo', days: 8, y: 1 },
        { name: 'Mediano plazo', days: 15, y: 0 },
        { name: 'Largo plazo', days: 30, y: 0 },
      ]);
    });

    it('risk-level-by-filters: 2 días es Crítico y 8 días es Alto', async () => {
      const { body } = await get(`risk-level-by-filters?${filters()}`);

      expect(body.seriesData.map(({ name, y }) => ({ name, y }))).toEqual([
        { name: 'Bajo', y: 0 },
        { name: 'Medio', y: 0 },
        { name: 'Alto', y: 1 },
        { name: 'Critico', y: 1 },
      ]);
    });

    // La UI abre la lista de hallazgos con estos ids al hacer clic en la
    // gráfica: deben ser los de la fila y contar lo mismo como filtro.
    it.each([
      ['areas-by-filters', 'areaIds', () => e2e.base.area.id],
      ['main-types-by-filters', 'mainTypeIds', () => e2e.base.mainType.id],
    ] as const)(
      '/%s devuelve los ids de cada fila',
      async (path, param, expectedId) => {
        const { body } = await get(`${path}?${filters()}`);

        expect(body.seriesData).toEqual([
          expect.objectContaining({ ids: [expectedId()], y: 5 }),
        ]);
        const filtered = await get(
          `status-by-filters?${filters({ [param]: body.seriesData[0].ids.join(',') })}`,
        );
        expect(filtered.body.total).toBe(5);
      },
    );

    // Clic en una barra de responsables o en el diagrama de flujo: la lista
    // de hallazgos con esos ids debe contar lo mismo que la gráfica.
    it('responsables y diagrama de flujo traen ids que la lista cuenta igual', async () => {
      const listCount = async (extra: Record<string, string>) =>
        (
          await e2e
            .call(
              'get',
              `/evidences?${filters(extra)}&page=1&limit=1`,
              e2e.tokens.general,
            )
            .expect(200)
        ).body.count as number;

      const { body: bars } = await get(
        `assigned-responsibles-by-filters?${filters()}`,
      );
      expect(bars.ids).toHaveLength(bars.categories.length);
      for (const [i, id] of bars.ids.entries())
        for (const { name, data } of bars.series)
          expect(
            await listCount({ responsibleIds: String(id), statuses: name }),
          ).toBe(data[i]);

      const { body: sankey } = await get(`sankey-by-filters?${filters()}`);
      const area = sankey.nodes.find((n: { column: number }) => n.column === 0);
      expect(area.areaIds).toEqual([e2e.base.area.id]);
      for (const link of sankey.links.filter(
        (l: { from: string }) => l.from === area.id,
      ))
        expect(
          await listCount({
            areaIds: area.areaIds.join(','),
            statuses: link.to.replace('status:', ''),
          }),
        ).toBe(link.weight);
    });

    it('status-by-filters por área y por responsable', async () => {
      const byArea = await get(
        `status-by-filters?${filters({ areaIds: String(e2e.base.area.id) })}`,
      );
      const byOtherArea = await get(
        `status-by-filters?${filters({ areaIds: '999' })}`,
      );
      const byResponsible = await get(
        `status-by-filters?${filters({ responsibleIds: String(e2e.base.users.general.id) })}`,
      );

      expect(byArea.body.total).toBe(5);
      expect(byOtherArea.body.total).toBe(0);
      expect(byResponsible.body.total).toBe(5);
    });

    it('status-by-filters con fechas inválidas responde 400', async () => {
      await e2e
        .call(
          'get',
          `/dashboard/status-by-filters?${filters({ startDate: '31/02/2026' })}`,
          e2e.tokens.general,
        )
        .expect(400);
      await e2e
        .call(
          'get',
          `/dashboard/status-by-filters?${filters({ startDate: range.endDate, endDate: range.startDate })}`,
          e2e.tokens.general,
        )
        .expect(400);
    });

    it('open-vs-closed solo considera las plantas del usuario y hallazgos activos', async () => {
      const { body } = await get('open-vs-closed');

      expect(body.categories).toEqual(['Tepotzotlán']);
      expect(body.series.map(({ data }) => data[0])).toEqual([2, 1]);
    });

    it('status cuenta por planta y estado en la base (GROUP BY)', async () => {
      const { body } = await get('status');

      expect(body).toEqual({
        statusData: [
          { name: 'Tepotzotlán (5)', y: 100, drilldown: 'Tepotzotlán' },
        ],
        statusSeries: [
          {
            name: 'Tepotzotlán',
            id: 'Tepotzotlán',
            data: [
              ['Abierto (2)', 40],
              ['En progreso (1)', 20],
              ['Cerrado (1)', 20],
              ['Cancelado (1)', 20],
            ],
          },
        ],
      });
    });

    it('accidents-by-month filtra por año (antes los mezclaba todos)', async () => {
      const year = now.getFullYear();
      const repo = e2e.dataSource.getRepository(AccidentRate);
      const rows = await repo.save([
        {
          captureDate: new Date(`${year}-03-15T12:00:00Z`),
          numberOfAccidents: 2,
          numberOfEmployees: 100,
        },
        {
          captureDate: new Date(`${year - 1}-03-15T12:00:00Z`),
          numberOfAccidents: 7,
          numberOfEmployees: 90,
        },
      ]);
      try {
        const current = await get('accidents-by-month');
        expect(current.body).toEqual([
          { mes: 3, anio: year, numberofemployees: 100, accidentes: 2 },
        ]);
        const previous = await get(`accidents-by-month?year=${year - 1}`);
        expect(previous.body).toEqual([
          { mes: 3, anio: year - 1, numberofemployees: 90, accidentes: 7 },
        ]);
      } finally {
        await repo.delete(rows.map(({ id }) => id));
      }
    });

    it('zones y main-types cuentan por planta en la base', async () => {
      const zones = await get('zones');
      expect(zones.body).toEqual({
        statusData: [
          { name: 'Tepotzotlán (5)', y: 100, drilldown: 'Tepotzotlán' },
        ],
        statusSeries: [
          {
            name: 'Tepotzotlán',
            id: 'Tepotzotlán',
            data: [[`${e2e.base.zone.name} (5)`, 100]],
          },
        ],
      });

      const mainTypes = await get('main-types');
      expect(mainTypes.body.series[0].data).toEqual([
        { name: 'Tepotzotlán (5)', y: 100, drilldown: 'Tepotzotlán (5)' },
      ]);
      expect(mainTypes.body.drilldown.series).toEqual([
        {
          name: 'Tepotzotlán',
          id: 'Tepotzotlán (5)',
          data: [[`${e2e.base.mainType.name} (5)`, 100]],
        },
      ]);
    });

    it('zones y main-types: el administrador ve sus dos plantas', async () => {
      const zones = await get('zones', e2e.tokens.admin);
      expect(zones.body.statusSeries[1]).toEqual({
        name: 'Manizales',
        id: 'Manizales',
        data: [[`${e2e.base.zoneColombia.name} (1)`, 100]],
      });
      const mainTypes = await get('main-types', e2e.tokens.admin);
      expect(
        mainTypes.body.series[0].data.map(({ name, y }) => ({ name, y })),
      ).toEqual([
        { name: 'Tepotzotlán (5)', y: 83.33 },
        { name: 'Manizales (1)', y: 16.67 },
      ]);
    });

    // Antes la petición fallaba (item.zone.name con zona nula).
    it('un hallazgo sin zona ni tipo se cuenta como "Sin zona" / "Sin tipo"', async () => {
      const orphan = await saveEvidence(e2e.dataSource, e2e.base, {
        zone: null,
        mainType: null,
        createdAt: now,
      });
      try {
        const zones = await get('zones');
        expect(zones.body.statusSeries[0].data).toEqual([
          [`${e2e.base.zone.name} (5)`, 83.33],
          ['Sin zona (1)', 16.67],
        ]);
        const mainTypes = await get('main-types');
        expect(mainTypes.body.drilldown.series[0].data).toEqual([
          [`${e2e.base.mainType.name} (5)`, 83.33],
          ['Sin tipo (1)', 16.67],
        ]);
      } finally {
        await e2e.dataSource.getRepository(Evidence).delete(orphan.id);
      }
    });

    it('status: el administrador ve la proporción entre sus dos plantas', async () => {
      const { body } = await get('status', e2e.tokens.admin);

      expect(body.statusData.map(({ name, y }) => ({ name, y }))).toEqual([
        { name: 'Tepotzotlán (5)', y: 83.33 },
        { name: 'Manizales (1)', y: 16.67 },
      ]);
      expect(body.statusSeries[1].data).toEqual([['Abierto (1)', 100]]);
    });
  });

  describe('el SQL de cada endpoint corre sobre el esquema real', () => {
    // business-intelligence/epp (solo administradores) está en bi-epp.int-spec.ts.
    const BY_PLANT = [
      'critical-zones',
      'ranking-of-responsibles',
      'average-resolution-time',
      'monthly-type-trend',
      'monthly-subtype-trend',
      'main-types-global-trend',
    ];
    const BY_FILTERS = [
      'priority-intervention-by-filters',
      'risk-level-by-filters',
      'areas-by-filters',
      'main-types-by-filters',
      'heatmap-by-filters',
      'assigned-responsibles-by-filters',
      'sankey-by-filters',
      'packed-bubble-by-filters',
      'solid-gauge-kpi-by-filters',
      'area-range-line-by-filters',
    ];
    const GLOBAL = [
      'status',
      'historical-by-month',
      'zones',
      'main-types',
      'evidences-by-month',
      'accidents-by-month',
      'top-users-by-plant',
    ];

    it.each(BY_PLANT)('/%s', async (path) => {
      await get(`${path}?manufacturingPlantId=1`);
    });

    it.each(BY_FILTERS)('/%s (con todos los filtros)', async (path) => {
      await get(`${path}?${filters()}`);
      await get(
        `${path}?${filters({
          areaIds: String(e2e.base.area.id),
          responsibleIds: String(e2e.base.users.general.id),
          mainTypeIds: String(e2e.base.mainType.id),
        })}`,
      );
    });

    it('/responsibles-by-filters exige áreas (400 sin ellas)', async () => {
      await e2e
        .call(
          'get',
          `/dashboard/responsibles-by-filters?${filters()}`,
          e2e.tokens.general,
        )
        .expect(400, /areaIds es obligatorio/);
      await get(
        `responsibles-by-filters?${filters({
          areaIds: String(e2e.base.area.id),
          mainTypeIds: String(e2e.base.mainType.id),
        })}`,
      );
    });

    it.each([...BY_FILTERS, 'status-by-filters', 'responsibles-by-filters'])(
      '/%s sin fechas responde 400',
      async (path) => {
        await e2e
          .call(
            'get',
            `/dashboard/${path}?manufacturingPlantId=1`,
            e2e.tokens.general,
          )
          .expect(400);
      },
    );

    it.each(BY_FILTERS)(
      '/%s: un supervisor sin responsables usa los hallazgos que supervisa',
      async (path) => {
        await get(
          `${path}?${filters({ responsibleIds: String(e2e.base.users.supervisor.id) })}`,
        );
      },
    );

    it.each(GLOBAL)('/%s', async (path) => {
      await get(path);
    });

    it.each([
      'main-types-global-trend-details',
      'percentage-compliance-by-zone',
    ])('/%s', async (path) => {
      await get(
        `${path}?manufacturingPlantId=1&mainTypeId=${e2e.base.mainType.id}`,
      );
    });
  });

  // Endpoints sin planta: no deben devolver datos de plantas ajenas al usuario
  // (historical-by-month los devolvía; corregido).
  describe('fugas entre plantas (usuario de Tepotzotlán)', () => {
    it('/historical-by-month: el administrador ve sus dos plantas', async () => {
      const { body } = await get('historical-by-month', e2e.tokens.admin);

      expect(body.series.map(({ name }) => name).sort()).toEqual([
        'Manizales',
        'Tepotzotlán',
      ]);
    });

    it.each([
      'status',
      'historical-by-month',
      'zones',
      'main-types',
      'evidences-by-month',
      'top-users-by-plant',
    ])('/%s no incluye datos de Manizales', async (path) => {
      const { body } = await get(path);

      expect(JSON.stringify(body)).not.toMatch(
        /Manizales|Bodega|General Colombia/,
      );
    });
  });

  // Regla escrita en el código: para glora@hadainternational.com el dashboard
  // excluye "Comportamiento inseguro" y "Condición insegura".
  describe('usuario con tipos restringidos', () => {
    let token: string;

    beforeAll(async () => {
      await e2e.dataSource
        .getRepository(MainType)
        .save({ name: 'Acto seguro' });
      await e2e.dataSource.getRepository(User).save({
        name: 'Usuario restringido',
        email: 'glora@hadainternational.com',
        password: await argon2.hash(TEST_PASSWORD),
        role: 'Administrador',
        manufacturingPlants: [e2e.base.plants.tepotzotlan],
      });
      token = await e2e.login('glora@hadainternational.com');
    });

    it('status-by-filters no cuenta "Condición insegura"', async () => {
      const { body } = await get(`status-by-filters?${filters()}`, token);

      expect(body.total).toBe(0);
    });

    it('pidiendo solo un tipo excluido tampoco cuenta nada', async () => {
      const { body } = await get(
        `status-by-filters?${filters({ mainTypeIds: String(e2e.base.mainType.id) })}`,
        token,
      );

      expect(body.total).toBe(0);
    });

    it.each([
      'main-types-by-filters',
      'areas-by-filters',
      'heatmap-by-filters',
    ])('/%s corre con la restricción', async (path) => {
      await get(`${path}?${filters()}`, token);
    });
  });

  // Al final: agrega hallazgos que cambiarían los conteos de las demás pruebas.
  it('ranking de responsables: cuenta solo hallazgos de la planta seleccionada', async () => {
    const { dataSource, base } = e2e;
    const { tepotzotlan, manizales } = base.plants;
    const users = dataSource.getRepository(User);
    const bothPlants = (name: string, email: string) =>
      users.save(
        users.create({
          name,
          email,
          password: TEST_PASSWORD,
          role: 'Supervisor',
          manufacturingPlants: [tepotzotlan, manizales],
        }),
      );
    const shared = await bothPlants(
      'Responsable Compartido',
      'compartido@hallazgos.test',
    );
    const onlyOther = await bothPlants(
      'Responsable Solo Manizales',
      'solo.manizales@hallazgos.test',
    );
    const inManizales = {
      manufacturingPlant: manizales,
      zone: base.zoneColombia,
      process: base.processColombia,
      supervisors: [],
    };
    await saveEvidence(dataSource, base, { responsibles: [shared] });
    for (let i = 0; i < 3; i++)
      await saveEvidence(dataSource, base, {
        ...inManizales,
        responsibles: [shared],
      });
    await saveEvidence(dataSource, base, {
      ...inManizales,
      responsibles: [onlyOther],
    });

    const { body } = await get(
      `ranking-of-responsibles?manufacturingPlantId=${tepotzotlan.id}`,
      e2e.tokens.admin,
    );
    const row = body.find(({ user_id }) => user_id === shared.id);
    // Antes: 4 (sumaba Manizales) y listaba a quien solo tenía de Manizales.
    expect(Number(row.total_asignadas)).toBe(1);
    expect(Number(row.total_mes_actual)).toBe(1);
    expect(body.map(({ user_id }) => user_id)).not.toContain(onlyOther.id);
  });

  // Caso real: dos responsables elegidos; uno es responsable de hallazgos y
  // el otro supervisa uno sin responsable. Antes, como el primero tenía
  // datos, las gráficas ya no buscaban como supervisor y perdían ese.
  describe('varias personas en el filtro de responsables', () => {
    const created: Evidence[] = [];
    afterAll(() =>
      e2e.dataSource.getRepository(Evidence).remove(created.splice(0)),
    );

    it('cada hallazgo cuenta por su responsable o, sin responsables, su supervisor', async () => {
      const { general, supervisor } = e2e.base.users;
      const both = [general.id, supervisor.id].join(',');
      const count = async (responsibleIds: string) => {
        const { body } = await get(
          `status-by-filters?${filters({ responsibleIds })}`,
        );
        return body.total as number;
      };
      const listCount = async (responsibleIds: string) =>
        (
          await e2e
            .call(
              'get',
              `/evidences?${filters({ responsibleIds })}&page=1&limit=1`,
              e2e.tokens.general,
            )
            .expect(200)
        ).body.count as number;

      const before = await count(both);
      // Solo lo supervisa `supervisor`, sin responsables: cuenta.
      created.push(
        await saveEvidence(e2e.dataSource, e2e.base, {
          supervisors: [supervisor],
          responsibles: [],
        }),
      );
      expect(await count(both)).toBe(before + 1);

      // Las dos personas son responsables: cuenta una vez.
      created.push(
        await saveEvidence(e2e.dataSource, e2e.base, {
          supervisors: [],
          responsibles: [general, supervisor],
        }),
      );
      expect(await count(both)).toBe(before + 2);
      expect(await count(both)).toBe(await listCount(both));
    });
  });
});
