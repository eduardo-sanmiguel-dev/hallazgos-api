import { NotFoundException, UnauthorizedException } from '@nestjs/common';
import type { Request } from 'express';

import { ROLE_ADMINISTRADOR } from '../constants/index.js';
import { RequestContextService } from './request-context.service.js';

describe('RequestContextService', () => {
  const service = new RequestContextService();

  it('expone la petición dentro del contexto, también tras await', async () => {
    const req = { user: { id: 7 } } as unknown as Request;

    await new Promise<void>((resolve, reject) => {
      RequestContextService.run(req, () => {
        expect(service.request).toBe(req);
        new Promise((r) => setTimeout(r, 5))
          .then(() => expect(service.request['user']).toEqual({ id: 7 }))
          .then(() => resolve(), reject);
      });
    });
  });

  it('aísla peticiones concurrentes', async () => {
    const seen: number[] = [];

    await Promise.all(
      [1, 2].map(
        (id) =>
          new Promise<void>((resolve, reject) => {
            RequestContextService.run(
              { user: { id } } as unknown as Request,
              () => {
                new Promise((r) => setTimeout(r, id === 1 ? 10 : 1))
                  .then(() => seen.push(service.request['user'].id))
                  .then(() => resolve(), reject);
              },
            );
          }),
      ),
    );

    expect(seen.sort()).toEqual([1, 2]);
  });

  it('solo acepta identificadores enteros de las plantas de la sesión', () => {
    RequestContextService.run(
      {
        user: { id: 1, manufacturingPlants: [{ id: 1 }] },
      } as unknown as Request,
      () => {
        expect(service.assertManufacturingPlant(1)).toBe(1);
        for (const id of [2, 0, -1, 1.5, NaN])
          expect(() => service.assertManufacturingPlant(id)).toThrow(
            'Planta no encontrada',
          );
      },
    );
  });
  it('un registro de otra planta responde 404 con el mensaje del registro', () => {
    RequestContextService.run(
      {
        user: { id: 1, manufacturingPlants: [{ id: 1 }] },
      } as unknown as Request,
      () => {
        expect(() =>
          service.assertOwnPlantRecord(1, 'Zona #5 no encontrada'),
        ).not.toThrow();
        // Ids de la base pueden llegar como texto.
        expect(() =>
          service.assertOwnPlantRecord('1' as never, 'x'),
        ).not.toThrow();
        expect(() =>
          service.assertOwnPlantRecord(2, 'Zona #5 no encontrada'),
        ).toThrow(new NotFoundException('Zona #5 no encontrada'));
      },
    );
  });
  it('falla con un mensaje claro fuera de una petición', () => {
    expect(() => service.request).toThrow(/No hay una petición activa/);
  });

  describe('usuario en sesión', () => {
    const within = (user: unknown, assert: () => void) =>
      RequestContextService.run({ user } as unknown as Request, assert);

    it('expone usuario, id, rol y plantas', () => {
      within(
        {
          id: 5,
          role: ROLE_ADMINISTRADOR,
          manufacturingPlants: [{ id: 1 }, { id: 3 }],
        },
        () => {
          expect(service.user.id).toBe(5);
          expect(service.userId).toBe(5);
          expect(service.isAdmin).toBe(true);
          expect(service.manufacturingPlantIds).toEqual([1, 3]);
          expect(service.sortedManufacturingPlantIds).toEqual([1, 3]);
        },
      );
    });

    it('isAdmin es false para otros roles y plantas vacías si no tiene', () => {
      within({ id: 6, role: 'Supervisor' }, () => {
        expect(service.isAdmin).toBe(false);
        expect(service.manufacturingPlantIds).toEqual([]);
      });
    });

    it('sin sesión: userOrNull es null y user responde 401', () => {
      within(undefined, () => {
        expect(service.userOrNull).toBeNull();
        expect(service.currentUserOrNull).toBeNull();
        expect(service.scopedPlantIds).toBeNull();
        expect(() => service.user).toThrow(UnauthorizedException);
      });
    });

    it('fuera de una petición HTTP currentUserOrNull y scopedPlantIds son null', () => {
      expect(service.currentUserOrNull).toBeNull();
      expect(service.scopedPlantIds).toBeNull();
    });

    it('scopedPlantIds devuelve ids numéricos o vacío si el usuario no tiene plantas', () => {
      within({ id: 5, manufacturingPlants: [{ id: 1 }, { id: '3' }] }, () => {
        expect(service.scopedPlantIds).toEqual([1, 3]);
      });
      within({ id: 6 }, () => {
        expect(service.scopedPlantIds).toEqual([]);
      });
    });
  });
});
