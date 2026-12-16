/**
 * E2E (app completa + base de pruebas): flujo de hallazgos.
 */
import { randomUUID } from 'crypto';
import { readdirSync, statSync, unlinkSync } from 'fs';
import { join } from 'path';
import sharp from 'sharp';
import XlsxPopulate from 'xlsx-populate';

import { Evidence } from '../../src/evidences/entities/evidence.entity.js';
import { Comment } from '../../src/evidences/entities/comments.entity.js';
import { MainType } from '../../src/main-types/entities/main-type.entity.js';
import { SecondaryType } from '../../src/secondary-types/entities/secondary-type.entity.js';
import { Zone } from '../../src/zones/entities/zone.entity.js';
import { binaryParser } from '../utils/index.js';
import { createE2eApp, type E2eApp } from './e2e-app.js';
import { saveEvidence, STATUSES } from './fixtures.js';
import { recordQueries } from './query-recorder.js';

// PNG de 1x1 para las imágenes de proceso y solución.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const IMAGES_DIR = join(
  __dirname,
  '..',
  '..',
  'public',
  'static',
  'images',
  'evidences',
);

describe('E2E: hallazgos', () => {
  let e2e: E2eApp;
  const startedAt = Date.now();

  beforeAll(async () => {
    e2e = await createE2eApp();
  });

  /** PNG de prueba subidos en esta corrida que siguen en disco. */
  const testUploads = () =>
    readdirSync(IMAGES_DIR).filter((name) => {
      const { size, mtimeMs } = statSync(join(IMAGES_DIR, name));
      return size === PNG.length && mtimeMs >= startedAt;
    });

  afterAll(async () => {
    // Borra los PNG de las peticiones que terminaron bien.
    for (const name of testUploads()) unlinkSync(join(IMAGES_DIR, name));
    await e2e?.close();
  });

  const fields = () => ({
    manufacturingPlantId: String(e2e.base.plants.tepotzotlan.id),
    type: String(e2e.base.mainType.id),
    typeHallazgo: String(e2e.base.secondaryType.id),
    zone: String(e2e.base.zone.id),
    process: String(e2e.base.process.id),
    description: 'Derrame en pasillo',
    priorityDays: '8',
  });

  describe('crear', () => {
    it('un usuario de la planta lo crea con los supervisores de la zona y del proceso', async () => {
      const res = await e2e
        .call('post', '/evidences', e2e.tokens.general)
        .field(fields())
        .attach('file', PNG, 'evidencia.png')
        .expect(201);

      const [created] = await e2e.dataSource.getRepository(Evidence).find({
        order: { id: 'DESC' },
        take: 1,
        relations: ['supervisors', 'responsibles'],
      });
      // Responde el id del hallazgo (antes, el texto "ok").
      expect(res.body).toEqual({ id: created.id });
      expect(created).toMatchObject({
        status: STATUSES.open,
        description: 'Derrame en pasillo',
        priorityDays: 8,
      });
      expect(created.supervisors.map(({ email }) => email)).toEqual([
        'supervisor@hallazgos.test',
      ]);
      expect(created.responsibles.map(({ email }) => email)).toEqual([
        'supervisor@hallazgos.test',
      ]);
    });

    it('una foto de más de 40 megapíxeles responde 400, no crea el hallazgo ni deja el archivo', async () => {
      const before = await e2e.dataSource.getRepository(Evidence).count();
      const filesBefore = readdirSync(IMAGES_DIR).length;
      // 8000 × 5001 px de un solo color: pesa ~120 KB (menos de los 2 MB).
      const huge = await sharp({
        create: { width: 8000, height: 5001, channels: 3, background: '#fff' },
      })
        .png()
        .toBuffer();

      await e2e
        .call('post', '/evidences', e2e.tokens.general)
        .field(fields())
        .attach('file', huge, 'enorme.png')
        .expect(400, /demasiados píxeles/);

      expect(await e2e.dataSource.getRepository(Evidence).count()).toBe(before);
      expect(readdirSync(IMAGES_DIR)).toHaveLength(filesBefore);
    });

    it('demasiados campos o un texto de más de 32 KB responden 400 sin crear ni dejar la foto', async () => {
      const before = await e2e.dataSource.getRepository(Evidence).count();
      const filesBefore = readdirSync(IMAGES_DIR).length;
      const extra = Object.fromEntries(
        Array.from({ length: 25 }, (_, i) => [`extra${i}`, 'x']),
      );

      for (const body of [
        { ...fields(), ...extra },
        { ...fields(), description: 'x'.repeat(33 * 1024) },
      ]) {
        await e2e
          .call('post', '/evidences', e2e.tokens.general)
          .field(body)
          .attach('file', PNG, 'evidencia.png')
          .expect(400, /demasiados datos o un texto demasiado largo/);
      }

      expect(await e2e.dataSource.getRepository(Evidence).count()).toBe(before);
      expect(readdirSync(IMAGES_DIR)).toHaveLength(filesBefore);
    });

    it('sin evidencia en una condición insegura responde 400 sin crear', async () => {
      const before = await e2e.dataSource.getRepository(Evidence).count();

      const res = await e2e
        .call('post', '/evidences', e2e.tokens.general)
        .field(fields())
        .expect(400);

      expect(res.body.message).toBe(
        'Debe capturar o adjuntar una imagen como evidencia del hallazgo',
      );
      expect(await e2e.dataSource.getRepository(Evidence).count()).toBe(before);
    });

    it('una clasificación sin foto obligatoria se crea sin evidencia (solo descripción)', async () => {
      const mainType = await e2e.dataSource
        .getRepository(MainType)
        .save({ name: 'Comportamiento inseguro', requiresEvidence: false });
      const secondaryType = await e2e.dataSource
        .getRepository(SecondaryType)
        .save({ name: 'No usa EPP', mainType });

      await e2e
        .call('post', '/evidences', e2e.tokens.general)
        .field({
          ...fields(),
          typeHallazgo: String(mainType.id),
          type: String(secondaryType.id),
        })
        .expect(201);

      const [created] = await e2e.dataSource.getRepository(Evidence).find({
        order: { id: 'DESC' },
        take: 1,
        relations: ['mainType'],
      });
      expect(created).toMatchObject({
        imgEvidence: '',
        mainType: { name: 'Comportamiento inseguro' },
      });
    });

    it('en una planta ajena responde 404 sin crear', async () => {
      await e2e
        .call('post', '/evidences', e2e.tokens.generalColombia)
        .field(fields())
        .expect(404);
    });

    it('sin campos obligatorios responde 400 y sin sesión 401', async () => {
      await e2e
        .call('post', '/evidences', e2e.tokens.general)
        .field({ description: 'x' })
        .expect(400);
      await e2e.call('post', '/evidences').field(fields()).expect(401);
    });

    it('una subida cortada a la mitad responde 400 en español, sin crear', async () => {
      const repository = e2e.dataSource.getRepository(Evidence);
      const before = await repository.count();
      // Multipart sin el cierre: así llega si se pierde la señal a la mitad.
      const truncated = Buffer.concat([
        Buffer.from(
          '--e2e-corte\r\n' +
            'Content-Disposition: form-data; name="file"; filename="evidencia.png"\r\n' +
            'Content-Type: image/png\r\n\r\n',
        ),
        PNG,
      ]);

      const res = await e2e
        .call('post', '/evidences', e2e.tokens.general)
        .set('Content-Type', 'multipart/form-data; boundary=e2e-corte')
        .send(truncated)
        .expect(400);

      expect(res.body).toMatchObject({
        code: 'BAD_REQUEST',
        message: 'La subida de la foto se interrumpió. Intenta de nuevo.',
      });
      expect(await repository.count()).toBe(before);
    });
  });

  describe('ver', () => {
    it('de la propia planta 200; de otra planta 404', async () => {
      const evidence = await saveEvidence(e2e.dataSource, e2e.base);

      await e2e
        .call('get', `/evidences/${evidence.id}`, e2e.tokens.general)
        .expect(200);
      await e2e
        .call('get', `/evidences/${evidence.id}`, e2e.tokens.generalColombia)
        .expect(404);
      await e2e.call('get', '/evidences/999999', e2e.tokens.admin).expect(404);
    });
  });

  describe('flujo de estados', () => {
    it('iniciar en progreso → cerrar → comentar; cerrar de nuevo responde 409', async () => {
      const { id } = await saveEvidence(e2e.dataSource, e2e.base);

      // Un General asignado no inicia ni cierra (regla del UI).
      await e2e
        .call('post', `/evidences/process/${id}`, e2e.tokens.general)
        .attach('file', PNG, 'proceso.png')
        .expect(403);
      // Sin imagen: 400.
      await e2e
        .call('post', `/evidences/process/${id}`, e2e.tokens.supervisor)
        .expect(400);

      const started = await e2e
        .call('post', `/evidences/process/${id}`, e2e.tokens.supervisor)
        .attach('file', PNG, 'proceso.png')
        .expect(201);
      expect(started.body.status).toBe(STATUSES.inProgress);
      expect(e2e.mail.sendInProgress).toHaveBeenCalled();

      // El administrador no cierra (regla del UI).
      await e2e
        .call('post', `/evidences/solution/${id}`, e2e.tokens.admin)
        .field({ descriptionSolution: 'Listo' })
        .expect(403);

      const closed = await e2e
        .call('post', `/evidences/solution/${id}`, e2e.tokens.supervisor)
        .field({ descriptionSolution: 'Se limpió' })
        .attach('file', PNG, 'solucion.png')
        .expect(201);
      expect(closed.body).toMatchObject({
        status: STATUSES.closed,
        descriptionSolution: 'Se limpió',
      });

      // Queda registrado quién lo inició y quién lo cerró (en la base y en la
      // respuesta), sin tocar a quien lo reportó.
      const supervisorId = e2e.base.users.supervisor.id;
      expect(started.body.startedBy).toMatchObject({ id: supervisorId });
      expect(closed.body.closedBy).toMatchObject({ id: supervisorId });
      const [row] = await e2e.dataSource.query(
        `SELECT "startedById", "closedById", "userId" FROM "evidence" WHERE id = $1`,
        [id],
      );
      expect(row).toEqual({
        startedById: supervisorId,
        closedById: supervisorId,
        userId: e2e.base.users.general.id,
      });

      const again = await e2e
        .call('post', `/evidences/solution/${id}`, e2e.tokens.supervisor)
        .field({ descriptionSolution: 'Otra vez' })
        .attach('file', PNG, 'solucion.png')
        .expect(409);
      expect(again.body.message).toMatch(/porque está en estado "Cerrado"/);

      // Comentar se permite en cualquier estado.
      const commented = await e2e
        .call('post', `/evidences/add/comment/${id}`, e2e.tokens.general)
        .send({ comment: 'Gracias' })
        .expect(201);
      expect(commented.body.comments.map(({ comment }) => comment)).toEqual([
        'Gracias',
      ]);
    });

    it('cerrar sin imagen: 400 si la clasificación exige foto; 201 si no', async () => {
      const { id } = await saveEvidence(e2e.dataSource, e2e.base);
      e2e.mail.sendSolution.mockClear();

      const rejected = await e2e
        .call('post', `/evidences/solution/${id}`, e2e.tokens.supervisor)
        .field({ descriptionSolution: 'Sin foto' })
        .expect(400);
      expect(rejected.body.message).toBe(
        'Debe capturar o adjuntar una imagen como evidencia del hallazgo',
      );
      const stillOpen = await e2e.dataSource
        .getRepository(Evidence)
        .findOneByOrFail({ id });
      expect(stillOpen.status).toBe(STATUSES.open);
      expect(e2e.mail.sendSolution).not.toHaveBeenCalled();

      const withoutPhoto = await e2e.dataSource
        .getRepository(MainType)
        .save({ name: 'E2E sin foto al cerrar', requiresEvidence: false });
      const { id: textOnlyId } = await saveEvidence(e2e.dataSource, e2e.base, {
        imgEvidence: '',
        mainType: withoutPhoto,
      });

      const closed = await e2e
        .call(
          'post',
          `/evidences/solution/${textOnlyId}`,
          e2e.tokens.supervisor,
        )
        .field({ descriptionSolution: 'Se habló con el equipo' })
        .expect(201);
      expect(closed.body).toMatchObject({
        status: STATUSES.closed,
        imgSolution: '',
        descriptionSolution: 'Se habló con el equipo',
      });
    });

    it('cancelar: un General 403; el administrador cancela; cancelar de nuevo 409', async () => {
      const { id } = await saveEvidence(e2e.dataSource, e2e.base);

      await e2e
        .call('delete', `/evidences/${id}`, e2e.tokens.general)
        .expect(403);

      const res = await e2e
        .call('delete', `/evidences/${id}`, e2e.tokens.admin)
        .expect(200);
      expect(res.body).toMatchObject({
        status: STATUSES.cancelled,
        isActive: false,
      });

      await e2e
        .call('delete', `/evidences/${id}`, e2e.tokens.admin)
        .expect(409);
    });

    it('reasignar a un usuario de otra planta responde 400', async () => {
      const { id } = await saveEvidence(e2e.dataSource, e2e.base);

      await e2e
        .call('patch', `/evidences/reassign/${id}`, e2e.tokens.supervisor)
        .send({ responsibleIds: [e2e.base.users.generalColombia.id] })
        .expect(400);
      await e2e
        .call('patch', `/evidences/reassign/${id}`, e2e.tokens.supervisor)
        .send({ responsibleIds: [e2e.base.users.admin.id] })
        .expect(200);
    });

    it('guarda quién reasignó y cuándo; sin reasignar, nulos', async () => {
      const { id } = await saveEvidence(e2e.dataSource, e2e.base);
      const detail = () =>
        e2e.call('get', `/evidences/${id}`, e2e.tokens.admin).expect(200);

      expect((await detail()).body).toMatchObject({
        reassignedBy: null,
        reassignedAt: null,
      });

      await e2e
        .call('patch', `/evidences/reassign/${id}`, e2e.tokens.supervisor)
        .send({ responsibleIds: [e2e.base.users.admin.id] })
        .expect(200);

      const { body } = await detail();
      expect(body.reassignedBy).toMatchObject({
        id: e2e.base.users.supervisor.id,
      });
      expect(new Date(body.reassignedAt).getTime()).not.toBeNaN();
    });
  });

  describe('imágenes de peticiones rechazadas', () => {
    it('si la petición falla (403, 404, 409) la imagen subida se borra; si termina bien se conserva', async () => {
      const { id } = await saveEvidence(e2e.dataSource, e2e.base);
      const before = testUploads();

      // 403: un General no inicia "en progreso".
      await e2e
        .call('post', `/evidences/process/${id}`, e2e.tokens.general)
        .attach('file', PNG, 'proceso.png')
        .expect(403);
      // 404: crear en una planta ajena.
      await e2e
        .call('post', '/evidences', e2e.tokens.generalColombia)
        .field(fields())
        .attach('file', PNG, 'hallazgo.png')
        .expect(404);
      expect(testUploads()).toEqual(before);

      // Termina bien: la imagen queda guardada.
      const started = await e2e
        .call('post', `/evidences/process/${id}`, e2e.tokens.supervisor)
        .attach('file', PNG, 'proceso.png')
        .expect(201);
      expect(testUploads()).toEqual(
        expect.arrayContaining([started.body.imgProcess]),
      );
      const afterSuccess = testUploads();

      // 409: iniciar otra vez un hallazgo que ya está en progreso.
      await e2e
        .call('post', `/evidences/process/${id}`, e2e.tokens.supervisor)
        .attach('file', PNG, 'proceso.png')
        .expect(409);
      expect(testUploads()).toEqual(afterSuccess);
    });
  });

  describe('listas y descargas', () => {
    // Mismo criterio que la gráfica "Hallazgos por responsable": un hallazgo
    // sin responsables cuenta para su supervisor. Antes la lista solo miraba
    // responsables y, al llegar desde la gráfica, mostraba menos.
    it('el filtro de responsables incluye lo que supervisan sin responsable', async () => {
      const { supervisor, general } = e2e.base.users;
      const noResponsible = await saveEvidence(e2e.dataSource, e2e.base, {
        supervisors: [supervisor],
        responsibles: [],
      });
      const withOtherResponsible = await saveEvidence(
        e2e.dataSource,
        e2e.base,
        { supervisors: [supervisor], responsibles: [general] },
      );
      const asResponsible = await saveEvidence(e2e.dataSource, e2e.base, {
        supervisors: [],
        responsibles: [supervisor],
      });
      const ids = [noResponsible, withOtherResponsible, asResponsible]
        .map(({ id }) => id)
        .join(',');

      const { body } = await e2e
        .call(
          'get',
          `/evidences?ids=${ids}&responsibleIds=${supervisor.id}&page=1&limit=100`,
          e2e.tokens.general,
        )
        .expect(200);

      expect(body.count).toBe(2);
      const byId = new Map(
        body.data.map((e: { id: number; responsibles: { id: number }[] }) => [
          e.id,
          e.responsibles.map((r) => r.id),
        ]),
      );
      expect(byId.get(noResponsible.id)).toEqual([]);
      expect(byId.get(asResponsible.id)).toEqual([supervisor.id]);
      expect(byId.has(withOtherResponsible.id)).toBe(false);
    });

    // "Sin zona" del dashboard: el lugar del hallazgo no tiene zona (área).
    it('"Sin zona" trae solo hallazgos cuyo lugar no tiene zona', async () => {
      const { plants, users } = e2e.base;
      const placeWithoutArea = await e2e.dataSource.getRepository(Zone).save({
        name: 'Patio sin zona',
        manufacturingPlant: plants.tepotzotlan,
        createdBy: users.admin,
      });
      const withoutArea = await saveEvidence(e2e.dataSource, e2e.base, {
        zone: placeWithoutArea,
      });
      const withArea = await saveEvidence(e2e.dataSource, e2e.base);
      const ids = [withoutArea.id, withArea.id].join(',');
      const list = (extra: string, status = 200) =>
        e2e
          .call(
            'get',
            `/evidences?ids=${ids}${extra}&page=1&limit=100`,
            e2e.tokens.general,
          )
          .expect(status);

      const only = await list('&withoutArea=true');
      expect(only.body.data.map((e) => e.id)).toEqual([withoutArea.id]);
      expect(only.body.count).toBe(1);
      const all = await list('&withoutArea=false');
      expect(all.body.count).toBe(2);
      const both = await list(
        `&withoutArea=true&areaIds=${e2e.base.zone.area.id}`,
      );
      expect(both.body).toEqual({ data: [], count: 0 });
      await list('&withoutArea=si', 400);
    });

    it('la lista solo trae hallazgos de las plantas del usuario', async () => {
      await saveEvidence(e2e.dataSource, e2e.base, {
        manufacturingPlant: e2e.base.plants.manizales,
        zone: e2e.base.zoneColombia,
        process: e2e.base.processColombia,
        user: e2e.base.users.generalColombia,
        supervisors: [],
        responsibles: [],
      });

      const list = (token: string) =>
        e2e.call('get', '/evidences?page=1&limit=100', token).expect(200);
      const general = await list(e2e.tokens.general);
      const colombia = await list(e2e.tokens.generalColombia);

      const plantsOf = (res) =>
        new Set(
          res.body.data.map(
            ({ manufacturingPlant }) => manufacturingPlant.name,
          ),
        );
      expect([...plantsOf(general)]).toEqual(['Tepotzotlán']);
      expect([...plantsOf(colombia)]).toEqual(['Manizales']);
      expect(general.body.count).toBe(general.body.data.length);
    });

    it('la lista pagina: page y limit con el total', async () => {
      const all = await e2e
        .call('get', '/evidences?page=1&limit=100', e2e.tokens.general)
        .expect(200);
      const firstPage = await e2e
        .call('get', '/evidences?page=1&limit=1', e2e.tokens.general)
        .expect(200);

      expect(firstPage.body.count).toBe(all.body.count);
      expect(firstPage.body.data).toHaveLength(Math.min(1, all.body.count));
    });

    it('el total se cuenta sin unir las colecciones de la lista y no cambia', async () => {
      const { users, plants } = e2e.base;
      // Varios supervisores y responsables: con las relaciones en el conteo
      // cada hallazgo se multiplicaba en filas.
      for (let i = 0; i < 2; i++)
        await saveEvidence(e2e.dataSource, e2e.base, {
          supervisors: [users.supervisor, users.general],
          responsibles: [users.general, users.supervisor],
        });
      const expected = async (responsibleId?: number) => {
        const [{ total }] = await e2e.dataSource.query(
          // Responsable o, sin responsables, supervisor (como la gráfica).
          `SELECT count(*)::int AS total
             FROM evidence e
            WHERE e."manufacturingPlantId" = $1
              AND ($2::int IS NULL
                OR EXISTS (SELECT 1 FROM evidence_responsibles_user r
                            WHERE r."evidenceId" = e.id AND r."userId" = $2)
                OR (NOT EXISTS (SELECT 1 FROM evidence_responsibles_user r
                                 WHERE r."evidenceId" = e.id)
                    AND EXISTS (SELECT 1 FROM evidence_supervisors_user s
                                 WHERE s."evidenceId" = e.id AND s."userId" = $2)))`,
          [plants.tepotzotlan.id, responsibleId ?? null],
        );
        return total as number;
      };

      let page;
      const queries = await recordQueries(async () => {
        page = await e2e
          .call('get', '/evidences?page=1&limit=1', e2e.tokens.general)
          .expect(200);
      });
      const countSql = queries.find((sql) => /^SELECT COUNT\(/i.test(sql));
      expect(countSql).toBeDefined();
      for (const relation of ['comments', 'supervisors', 'responsibles'])
        expect(countSql).not.toContain(relation);
      expect(page.body.data).toHaveLength(1);
      expect(page.body.count).toBe(await expected());

      // Filtrar por responsable sí une esa relación (y cuenta igual).
      const filtered = await e2e
        .call(
          'get',
          `/evidences?page=1&limit=1&responsible=${users.supervisor.id}`,
          e2e.tokens.general,
        )
        .expect(200);
      expect(filtered.body.count).toBe(await expected(users.supervisor.id));
      expect(filtered.body.count).toBeGreaterThanOrEqual(2);
    });

    it('la página trae las colecciones completas sin unirlas entre sí', async () => {
      const { users } = e2e.base;
      const evidence = await saveEvidence(e2e.dataSource, e2e.base, {
        supervisors: [users.supervisor, users.general],
        responsibles: [users.general, users.supervisor],
      });
      await e2e.dataSource.getRepository(Comment).save([
        { comment: 'Primero', evidence, user: users.general },
        { comment: 'Segundo', evidence, user: users.supervisor },
      ]);
      const COLLECTION_TABLES = [
        'evidence_supervisors_user',
        'evidence_responsibles_user',
        '"comments"',
      ];
      const names = (list: { name: string }[]) =>
        list.map(({ name }) => name).sort();

      let page;
      const queries = await recordQueries(async () => {
        // Orden por id descendente: el recién creado es el primero.
        page = await e2e
          .call('get', '/evidences?page=1&limit=1', e2e.tokens.general)
          .expect(200);
      });

      // Ninguna consulta junta dos colecciones (el producto cartesiano).
      for (const sql of queries)
        expect(
          COLLECTION_TABLES.filter((table) => sql.includes(table)).length,
        ).toBeLessThanOrEqual(1);
      const [row] = page.body.data;
      expect(row.id).toBe(evidence.id);
      expect(names(row.supervisors)).toEqual(
        names([users.general, users.supervisor]),
      );
      expect(row.supervisors[0]).not.toHaveProperty('email');
      expect(names(row.responsibles)).toEqual(
        names([users.general, users.supervisor]),
      );
      expect(row.responsibles[0]).not.toHaveProperty('email');
      expect(
        row.comments.map(({ comment, user }) => [comment, user.name]),
      ).toEqual([
        ['Primero', users.general.name],
        ['Segundo', users.supervisor.name],
      ]);
      expect(row.comments[0].user).not.toHaveProperty('email');

      // Con filtro de responsable, la columna trae solo ese (como antes).
      const filtered = await e2e
        .call(
          'get',
          `/evidences?page=1&limit=1&responsible=${users.supervisor.id}`,
          e2e.tokens.general,
        )
        .expect(200);
      const [filteredRow] = filtered.body.data;
      expect(filteredRow.id).toBe(evidence.id);
      expect(names(filteredRow.responsibles)).toEqual([users.supervisor.name]);
      expect(filteredRow.supervisors).toHaveLength(2);
    });

    it('por HTTP siempre pagina: sin page la primera página y como máximo 100', async () => {
      // Sin page ni limit: la primera página, no todos los hallazgos.
      const first = await e2e
        .call('get', '/evidences', e2e.tokens.general)
        .expect(200);
      expect(first.body).toEqual({
        data: expect.any(Array),
        count: expect.any(Number),
      });
      expect(first.body.data.length).toBeLessThanOrEqual(10);

      for (const limit of ['101', '100000', '-1', '0']) {
        const res = await e2e
          .call('get', `/evidences?page=1&limit=${limit}`, e2e.tokens.general)
          .expect(400);
        expect(res.body.message).toBe(
          'Registros por página: debe ser de 1 a 100.',
        );
      }

      // Los catálogos chicos de administración conservan "Todos".
      const zones = await e2e
        .call('get', '/zones?page=1&limit=-1', e2e.tokens.admin)
        .expect(200);
      expect(zones.body.data.length).toBe(zones.body.count);
    });

    it('la lista sin sesión responde 401', async () => {
      await e2e.call('get', '/evidences?page=1&limit=10').expect(401);
    });

    it('descarga Excel 200 con período; sin período, más de 12 meses o tipo desconocido 400', async () => {
      const res = await e2e
        .call(
          'get',
          '/evidences/download/xlsx?startDate=01/01/2026&endDate=31/12/2026&timeZone=America/Mexico_City',
          e2e.tokens.general,
        )
        .expect(200);

      expect(res.headers['content-type']).toContain('spreadsheetml');
      for (const query of [
        '',
        'startDate=01/01/2026',
        'startDate=01/01/2026&endDate=01/01/2027',
      ]) {
        await e2e
          .call('get', `/evidences/download/xlsx?${query}`, e2e.tokens.general)
          .expect(400);
      }
      await e2e
        .call('get', '/evidences/download/csv', e2e.tokens.general)
        .expect(400);
    });

    it('Excel conserva valores, filtros y permisos con varias asignaciones y comentarios', async () => {
      const { users, plants, zone, process, mainType, secondaryType } =
        e2e.base;
      const first = await saveEvidence(e2e.dataSource, e2e.base, {
        supervisors: [users.general, users.supervisor],
        responsibles: [users.general, users.supervisor],
        status: STATUSES.closed,
        isActive: false,
      });
      const second = await saveEvidence(e2e.dataSource, e2e.base, {
        supervisors: [],
        responsibles: [],
        process: null,
      });
      const foreign = await saveEvidence(e2e.dataSource, e2e.base, {
        manufacturingPlant: plants.manizales,
        zone: e2e.base.zoneColombia,
        process: e2e.base.processColombia,
        user: users.generalColombia,
      });
      await e2e.dataSource.getRepository(Comment).save([
        { evidence: first, user: users.general, comment: 'Primero' },
        { evidence: first, user: users.supervisor, comment: 'Segundo' },
      ]);
      // Texto de la hora guardada, sin conversión del driver.
      await e2e.dataSource.query(
        `UPDATE evidence SET "createdAt" = '2026-10-01 09:30:00',
          "solutionDate" = '2026-10-02 10:45:00' WHERE id = $1`,
        [first.id],
      );
      const ids = [first.id, second.id, foreign.id].join(',');
      // El Excel exige período: la lista recibe el mismo para comparar.
      const period = 'startDate=01/01/2026&endDate=31/12/2026';
      const cases = [
        `ids=${ids}&${period}`,
        `ids=${ids}&responsibleIds=${users.supervisor.id}&${period}`,
        `ids=${ids}&manufacturingPlantId=${plants.tepotzotlan.id}&mainTypeIds=${mainType.id}&secondaryTypeIds=${secondaryType.id}&areaIds=${zone.area.id}&zoneIds=${zone.id}&processIds=${process.id}&statuses=${STATUSES.closed}&startDate=01/10/2026&endDate=02/10/2026`,
        `ids=${ids}&manufacturingPlantId=${plants.manizales.id}&${period}`,
      ];
      for (const query of cases) {
        // La lista HTTP siempre pagina: 100 alcanzan para estos casos.
        const list = await e2e
          .call(
            'get',
            `/evidences?${query}&page=1&limit=100`,
            e2e.tokens.general,
          )
          .expect(200);
        const res = await e2e
          .call(
            'get',
            `/evidences/download/xlsx?${query}&page=1&limit=1&timeZone=America/Bogota`,
            e2e.tokens.general,
          )
          .buffer(true)
          .parse(binaryParser)
          .expect(200);
        const workbook = await XlsxPopulate.fromDataAsync(res.body);
        const rows = workbook.sheet('Hallazgos').usedRange().value();
        expect(rows).toHaveLength(list.body.data.length + 1);
        expect(rows.slice(1).map((row) => row[0])).toEqual(
          list.body.data.map((e) => e.id),
        );
        expect(rows.slice(1).map((row) => row[0])).not.toContain(foreign.id);
        list.body.data.forEach((e, index) => {
          const row = rows[index + 1];
          const names = (values) => values.map((v) => v.name).sort();
          const cellNames = (value) =>
            value ? String(value).split(', ').sort() : [];
          expect(row.slice(0, 8)).toEqual([
            e.id,
            e.status,
            e.isActive ? 1 : 0,
            e.manufacturingPlant.name,
            e.mainType.name,
            e.secondaryType.name,
            e.zone.name,
            e.user.name,
          ]);
          expect(cellNames(row[10])).toEqual(names(e.supervisors));
          expect(cellNames(row[11])).toEqual(names(e.responsibles));
          expect(row[12] || '').toBe(e.process?.name || '');
          if (e.id === first.id) {
            const dateSerial = (iso) =>
              (Date.parse(iso) - Date.UTC(1899, 11, 30)) / 86400000;
            expect(row[8]).toBeCloseTo(dateSerial('2026-10-01T10:30:00Z'), 8);
            expect(row[9]).toBeCloseTo(dateSerial('2026-10-02T11:45:00Z'), 8);
          }
        });
      }
    });

    it('la hoja de filtros no nombra usuarios, lugares ni plantas de otra planta', async () => {
      const colombia = e2e.base.users.generalColombia;
      const filtersOf = async (extra: string) => {
        const res = await e2e
          .call(
            'get',
            `/evidences/download/xlsx?startDate=01/01/2026&endDate=31/12/2026&timeZone=America/Mexico_City&${extra}`,
            e2e.tokens.general,
          )
          .buffer(true)
          .parse(binaryParser)
          .expect(200);
        const workbook = await XlsxPopulate.fromDataAsync(res.body);
        const rows = workbook
          .sheet('Filtros')
          .usedRange()
          .value() as string[][];
        return {
          disposition: res.headers['content-disposition'] as string,
          byField: Object.fromEntries(
            rows.map(([field, value]) => [field, value]),
          ),
        };
      };

      const foreign = await filtersOf(
        `responsibleIds=${colombia.id}&zoneIds=${e2e.base.zoneColombia.id}`,
      );
      expect(foreign.byField['Responsables']).toBe(`ID ${colombia.id}`);
      expect(foreign.byField['Lugar']).toBe(`ID ${e2e.base.zoneColombia.id}`);

      const plant = await filtersOf(
        `manufacturingPlantId=${e2e.base.plants.manizales.id}`,
      );
      expect(plant.byField['Planta']).toBe(
        `ID ${e2e.base.plants.manizales.id}`,
      );
      expect(plant.disposition).not.toContain('Manizales');

      // Control: los de su planta sí se nombran.
      const own = await filtersOf(
        `responsibleIds=${e2e.base.users.supervisor.id}&zoneIds=${e2e.base.zone.id}`,
      );
      expect(own.byField['Responsables']).toBe(e2e.base.users.supervisor.name);
      expect(own.byField['Lugar']).toBe(e2e.base.zone.name);
    });

    // El PDF exige planta (como la UI).
    const pdfUrl = () =>
      `/evidences/download/pdf?manufacturingPlantId=${e2e.base.plants.tepotzotlan.id}&timeZone=America/Mexico_City`;

    it('el PDF sin planta responde 400', async () => {
      await e2e
        .call('get', '/evidences/download/pdf', e2e.tokens.general)
        .expect(400, /Seleccione una planta/);
    });

    it('el PDF incluye las fotos de los hallazgos (no la de "imagen no encontrada")', async () => {
      const res = await e2e
        .call('get', pdfUrl(), e2e.tokens.general)
        .buffer(true)
        .parse(binaryParser)
        .expect(200);

      expect(res.headers['content-disposition']).toMatch(
        /filename="Hallazgos_Tepotzotl[^_]*_.*\.pdf"/,
      );
      const pdf = (res.body as Buffer).toString('latin1');
      // Las fotos subidas en estas pruebas son PNG de 1x1; la de "imagen no
      // encontrada" mide 225x225. Antes todas salían como esta última.
      expect(pdf).toMatch(/\/Width 1\b/);
    });

    it('una foto WebP no rompe el PDF (pdfmake solo acepta JPG y PNG)', async () => {
      const repository = e2e.dataSource.getRepository(Evidence);
      const [evidence] = await repository.find({
        order: { id: 'ASC' },
        take: 1,
      });
      const name = `db-spec-${randomUUID()}.webp`;
      await sharp({
        create: { width: 300, height: 200, channels: 3, background: '#2a6' },
      })
        .webp()
        .toFile(join(IMAGES_DIR, name));
      await repository.update(evidence.id, { imgEvidence: name });
      try {
        const res = await e2e
          .call('get', pdfUrl(), e2e.tokens.general)
          .buffer(true)
          .parse(binaryParser)
          .expect(200);

        const pdf = (res.body as Buffer).toString('latin1');
        expect(pdf.startsWith('%PDF')).toBe(true);
        // Miniatura JPG (antes: 500 "Unknown image format").
        expect(pdf).toMatch(/\/Width 100\b/);
        expect(pdf).toContain('/DCTDecode');
      } finally {
        await repository.update(evidence.id, {
          imgEvidence: evidence.imgEvidence,
        });
        unlinkSync(join(IMAGES_DIR, name));
      }
    });
  });
});
