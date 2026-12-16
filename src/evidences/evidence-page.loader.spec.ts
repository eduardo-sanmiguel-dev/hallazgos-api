import { BadRequestException } from '@nestjs/common';

import {
  buildManufacturingPlant,
  createQueryBuilderMock,
  createRepositoryMock,
} from '../../test/utils/index.js';
import type { Evidence } from './entities/evidence.entity.js';
import type { QueryEvidenceDto } from './dto/query.evidence.dto.js';
import {
  buildCreatedAtRanges,
  buildCreatedAtRawFilter,
  loadEvidencePage,
  parseCsvPositiveInts,
  parseCsvStrings,
  type ParsedEvidenceFilters,
} from './evidence-page.loader.js';

describe('evidence-page.loader', () => {
  const mxPlant = buildManufacturingPlant({
    id: 1,
    name: 'Tepotzotlán',
    timeZone: 'America/Mexico_City',
  });
  const coPlant = buildManufacturingPlant({
    id: 2,
    name: 'Manizales',
    timeZone: 'America/Bogota',
  });

  describe('parsers CSV', () => {
    it('parseCsvPositiveInts ignora vacíos, no numéricos y <= 0', () => {
      expect(parseCsvPositiveInts(undefined)).toEqual([]);
      expect(parseCsvPositiveInts('1, 2, 0, -3, abc, 4.5, 7')).toEqual([
        1, 2, 7,
      ]);
    });

    it('parseCsvStrings recorta espacios y omite vacíos', () => {
      expect(parseCsvStrings(undefined)).toEqual([]);
      expect(parseCsvStrings(' Abierto , , Cerrado ')).toEqual([
        'Abierto',
        'Cerrado',
      ]);
    });
  });

  describe('buildCreatedAtRanges y buildCreatedAtRawFilter', () => {
    it('sin fechas devuelve undefined', () => {
      expect(
        buildCreatedAtRanges(undefined, undefined, [mxPlant]),
      ).toBeUndefined();
      expect(buildCreatedAtRawFilter(undefined)).toBeUndefined();
      expect(buildCreatedAtRawFilter([])).toBeUndefined();
    });

    it('agrupa plantas en la misma zona y genera constantes timestamptz', () => {
      const mx2 = buildManufacturingPlant({
        id: 3,
        timeZone: 'America/Mexico_City',
      });
      const ranges = buildCreatedAtRanges('01/10/2026', '15/10/2026', [
        mxPlant,
        mx2,
      ]);
      expect(ranges).toHaveLength(1);
      expect(ranges[0].plantIds).toEqual([1, 3]);
      expect(ranges[0].from).toEqual(new Date('2026-10-01T06:00:00.000Z'));
      expect(ranges[0].toExclusive).toEqual(
        new Date('2026-10-16T06:00:00.000Z'),
      );

      const raw = buildCreatedAtRawFilter(ranges);
      expect(raw.getSql('"Evidence"."createdAt"')).toBe(
        '"Evidence"."createdAt" >= :createdFrom AND "Evidence"."createdAt" < :createdTo',
      );
      expect(raw.objectLiteralParameters).toEqual({
        createdFrom: ranges[0].from,
        createdTo: ranges[0].toExclusive,
      });
    });

    it('genera solo inicio o solo fin para una zona', () => {
      const onlyStart = buildCreatedAtRawFilter(
        buildCreatedAtRanges('01/10/2026', undefined, [mxPlant]),
      );
      expect(onlyStart.getSql('"Evidence"."createdAt"')).toBe(
        '"Evidence"."createdAt" >= :createdFrom',
      );

      const onlyEnd = buildCreatedAtRawFilter(
        buildCreatedAtRanges(undefined, '15/10/2026', [mxPlant]),
      );
      expect(onlyEnd.getSql('"Evidence"."createdAt"')).toBe(
        '"Evidence"."createdAt" < :createdTo',
      );
    });

    it('con plantas en múltiples zonas genera disyunción indexable sin subconsulta correlacionada', () => {
      const ranges = buildCreatedAtRanges('01/10/2026', '15/10/2026', [
        mxPlant,
        coPlant,
      ]);
      expect(ranges).toHaveLength(2);
      const raw = buildCreatedAtRawFilter(ranges);
      const sql = raw.getSql('"Evidence"."createdAt"');

      expect(sql).toBe(
        '(("Evidence"."manufacturingPlantId" IN (:...tzPlants0) AND "Evidence"."createdAt" >= :createdFrom0 AND "Evidence"."createdAt" < :createdTo0)' +
          ' OR ("Evidence"."manufacturingPlantId" IN (:...tzPlants1) AND "Evidence"."createdAt" >= :createdFrom1 AND "Evidence"."createdAt" < :createdTo1))',
      );
      expect(sql).not.toContain('SELECT');
      expect(raw.objectLiteralParameters).toMatchObject({
        tzPlants0: [1],
        tzPlants1: [2],
        createdFrom0: new Date('2026-10-01T06:00:00.000Z'),
        createdFrom1: new Date('2026-10-01T05:00:00.000Z'),
      });
    });

    it('múltiples zonas con solo inicio o solo fin omite el límite ausente', () => {
      const startOnly = buildCreatedAtRawFilter(
        buildCreatedAtRanges('01/10/2026', undefined, [mxPlant, coPlant]),
      );
      expect(startOnly.getSql('"Evidence"."createdAt"')).not.toContain(
        'createdTo',
      );
      const endOnly = buildCreatedAtRawFilter(
        buildCreatedAtRanges(undefined, '15/10/2026', [mxPlant, coPlant]),
      );
      expect(endOnly.getSql('"Evidence"."createdAt"')).not.toContain(
        'createdFrom',
      );
    });

    it('rechaza inicio mayor a fin con 400', () => {
      expect(() =>
        buildCreatedAtRanges('15/10/2026', '01/10/2026', [mxPlant]),
      ).toThrow(
        new BadRequestException(
          'La fecha de inicio no puede ser mayor a la fecha de fin',
        ),
      );
    });
  });

  describe('loadEvidencePage', () => {
    const baseFilters = (
      overrides: Partial<ParsedEvidenceFilters> = {},
    ): ParsedEvidenceFilters => ({
      evidenceIds: [],
      manufacturingPlantsIds: [1],
      mainTypeIds: [],
      secondaryTypeIds: [],
      areaIds: [],
      onlyWithoutArea: false,
      zoneIds: [],
      processIds: [],
      responsibleIds: [],
      statuses: [],
      ...overrides,
    });

    it('si count es 0 no ejecuta QueryBuilder ni consultas de colecciones', async () => {
      const repo = createRepositoryMock<Evidence>();
      repo.count.mockResolvedValue(0);

      await expect(
        loadEvidencePage(
          repo,
          baseFilters(),
          {} as QueryEvidenceDto,
          {},
          1,
          10,
        ),
      ).resolves.toEqual({ data: [], count: 0 });
      expect(repo.createQueryBuilder).not.toHaveBeenCalled();
      expect(repo.query).not.toHaveBeenCalled();
    });

    it('si la página queda fuera de rango (sin ids) devuelve vacío sin hidratar', async () => {
      const repo = createRepositoryMock<Evidence>();
      repo.count.mockResolvedValue(5);
      repo.queryBuilder.getRawMany.mockResolvedValue([]);

      await expect(
        loadEvidencePage(
          repo,
          baseFilters(),
          {} as QueryEvidenceDto,
          {},
          0,
          10,
        ),
      ).resolves.toEqual({ data: [], count: 5 });
      expect(repo.query).not.toHaveBeenCalled();
      expect(repo.queryBuilder.offset).toHaveBeenCalledWith(0);
      expect(repo.queryBuilder.limit).toHaveBeenCalledWith(10);
    });

    it('pagina ids, hidrata en paralelo con supervisores/responsables/comentarios y preserva orden', async () => {
      const repo = createRepositoryMock<Evidence>();
      const idQb = createQueryBuilderMock();
      const hydrateQb = createQueryBuilderMock();
      repo.createQueryBuilder
        .mockReturnValueOnce(idQb as never)
        .mockReturnValueOnce(hydrateQb as never);
      repo.count.mockResolvedValue(2);
      idQb.getRawMany.mockResolvedValue([{ id: 10 }, { id: 5 }]);
      hydrateQb.getMany.mockResolvedValue([
        { id: 5, status: 'Abierto' },
        { id: 10, status: 'Cerrado' },
      ] as Evidence[]);
      repo.query
        .mockResolvedValueOnce([
          { evidenceId: 10, id: 1, name: 'Sup A' },
          { evidenceId: 10, id: 2, name: 'Sup B' },
        ])
        .mockResolvedValueOnce([{ evidenceId: 10, id: 3, name: 'Resp A' }])
        .mockResolvedValueOnce([
          {
            evidenceId: 10,
            id: 99,
            comment: 'Listo',
            createdAt: new Date('2026-10-01T12:00:00Z'),
            userName: 'Ana',
          },
        ]);

      const result = await loadEvidencePage(
        repo,
        baseFilters(),
        {} as QueryEvidenceDto,
        {},
        2,
        10,
      );

      expect(result.count).toBe(2);
      expect(result.data.map(({ id }) => id)).toEqual([10, 5]);
      expect(result.data[0]).toMatchObject({
        id: 10,
        supervisors: [
          { id: 1, name: 'Sup A' },
          { id: 2, name: 'Sup B' },
        ],
        responsibles: [{ id: 3, name: 'Resp A' }],
        comments: [
          {
            id: 99,
            comment: 'Listo',
            createdAt: new Date('2026-10-01T12:00:00Z'),
            user: { name: 'Ana' },
          },
        ],
      });
      expect(result.data[1]).toMatchObject({
        id: 5,
        supervisors: [],
        responsibles: [],
        comments: [],
      });
      expect(idQb.orderBy).toHaveBeenCalledWith('evidence.id', 'DESC');
      expect(idQb.offset).toHaveBeenCalledWith(10);
      expect(idQb.limit).toHaveBeenCalledWith(10);
      expect(hydrateQb.select).toHaveBeenCalledWith(
        expect.arrayContaining([
          'manufacturingPlant.timeZone',
          'mainType.requiresEvidence',
          'startedBy.name',
          'closedBy.name',
          'reassignedBy.name',
        ]),
      );
      expect(repo.query).toHaveBeenCalledTimes(3);
    });

    it('aplica todos los filtros opcionales, multi-zona y cada columna ordenable', async () => {
      const sortColumns = [
        'mainType',
        'secondaryType',
        'zone',
        'area',
        'process',
        'user',
        'createdAt',
      ] as const;

      for (const orderBy of sortColumns) {
        const repo = createRepositoryMock<Evidence>();
        const idQb = createQueryBuilderMock();
        repo.createQueryBuilder.mockReturnValue(idQb as never);
        repo.count.mockResolvedValue(1);
        idQb.getRawMany.mockResolvedValue([]);

        await loadEvidencePage(
          repo,
          baseFilters({
            evidenceIds: [1],
            mainTypeIds: [2],
            secondaryTypeIds: [3],
            zoneIds: [4],
            areaIds: orderBy === 'zone' || orderBy === 'area' ? [] : [5],
            onlyWithoutArea: orderBy === 'area',
            processIds: [6],
            statuses: ['Abierto'],
            responsibleIds: [7],
            createdAtRanges:
              orderBy === 'mainType'
                ? buildCreatedAtRanges('01/10/2026', '15/10/2026', [mxPlant])
                : orderBy === 'secondaryType'
                  ? buildCreatedAtRanges('01/10/2026', undefined, [mxPlant])
                  : orderBy === 'zone'
                    ? buildCreatedAtRanges(undefined, '15/10/2026', [mxPlant])
                    : orderBy === 'area'
                      ? buildCreatedAtRanges('01/10/2026', '15/10/2026', [
                          mxPlant,
                          coPlant,
                        ])
                      : orderBy === 'process'
                        ? buildCreatedAtRanges('01/10/2026', undefined, [
                            mxPlant,
                            coPlant,
                          ])
                        : buildCreatedAtRanges(undefined, '15/10/2026', [
                            mxPlant,
                            coPlant,
                          ]),
          }),
          { orderBy, order: 'asc' } as QueryEvidenceDto,
          {},
          1,
          -1,
        );

        expect(idQb.addOrderBy).toHaveBeenCalledWith('evidence.id', 'ASC');
        expect(idQb.limit).not.toHaveBeenCalled();
      }
    });

    it('ordena por area sin filtro previo de area haciendo leftJoin a zone y area', async () => {
      const repo = createRepositoryMock<Evidence>();
      const idQb = createQueryBuilderMock();
      repo.createQueryBuilder.mockReturnValue(idQb as never);
      repo.count.mockResolvedValue(1);
      idQb.getRawMany.mockResolvedValue([]);

      await loadEvidencePage(
        repo,
        baseFilters(),
        { orderBy: 'area', order: 'desc' } as QueryEvidenceDto,
        {},
        1,
        10,
      );

      expect(idQb.leftJoin).toHaveBeenCalledWith('evidence.zone', 'zone');
      expect(idQb.leftJoin).toHaveBeenCalledWith('zone.area', 'area');
    });

    it('con responsibleIds pasa el filtro a la consulta de responsibles', async () => {
      const repo = createRepositoryMock<Evidence>();
      const idQb = createQueryBuilderMock();
      const hydrateQb = createQueryBuilderMock();
      repo.createQueryBuilder
        .mockReturnValueOnce(idQb as never)
        .mockReturnValueOnce(hydrateQb as never);
      repo.count.mockResolvedValue(1);
      idQb.getRawMany.mockResolvedValue([{ id: 10 }]);
      hydrateQb.getMany.mockResolvedValue([{ id: 10 }] as Evidence[]);

      await loadEvidencePage(
        repo,
        baseFilters({ responsibleIds: [300] }),
        {} as QueryEvidenceDto,
        {},
        1,
        10,
      );

      expect(repo.query).toHaveBeenNthCalledWith(
        2,
        expect.stringContaining('evidence_responsibles_user'),
        [[10], [300]],
      );
    });
  });
});
