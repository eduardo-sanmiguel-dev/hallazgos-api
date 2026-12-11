import { buildInspectionFileName } from './extinguisher-inspection-file-name.js';

describe('buildInspectionFileName', () => {
  it('México: hora de México y UTC-06', () => {
    expect(
      buildInspectionFileName({
        id: 2,
        plantName: 'Tepotzotlán',
        timeZone: 'America/Mexico_City',
        createdAt: new Date('2026-05-19T21:37:33.259Z'),
      }),
    ).toBe('RGOSGSST49_2_Tepotzotlan_2026-05-19_1537_UTC-06.xlsx');
  });

  it('Bogotá: el mismo instante en hora de Bogotá y UTC-05', () => {
    expect(
      buildInspectionFileName({
        id: 4,
        plantName: 'Hada International',
        timeZone: 'America/Bogota',
        createdAt: new Date('2026-10-05T15:21:02.784Z'),
      }),
    ).toBe('RGOSGSST49_4_Hada-International_2026-10-05_1021_UTC-05.xlsx');
  });

  it('dos plantas del mismo país con zonas distintas usan cada una la suya', () => {
    const createdAt = new Date('2026-03-09T20:15:00Z');
    expect(
      buildInspectionFileName({
        id: 48,
        plantName: 'Cancún',
        timeZone: 'America/Cancun',
        createdAt,
      }),
    ).toBe('RGOSGSST49_48_Cancun_2026-03-09_1515_UTC-05.xlsx');
    expect(
      buildInspectionFileName({
        id: 48,
        plantName: 'Tijuana',
        timeZone: 'America/Tijuana',
        createdAt,
      }),
    ).toBe('RGOSGSST49_48_Tijuana_2026-03-09_1315_UTC-07.xlsx');
  });

  it('usa el desfase de la fecha de creación (México en julio de 2022: UTC-05)', () => {
    expect(
      buildInspectionFileName({
        id: 9,
        plantName: 'Tepotzotlán',
        timeZone: 'America/Mexico_City',
        createdAt: new Date('2022-07-15T15:00:00Z'),
      }),
    ).toBe('RGOSGSST49_9_Tepotzotlan_2022-07-15_1000_UTC-05.xlsx');
  });

  it('sin zona usa la de México', () => {
    expect(
      buildInspectionFileName({
        id: 3,
        plantName: 'Tepotzotlán',
        createdAt: new Date('2026-05-19T21:37:00Z'),
      }),
    ).toBe('RGOSGSST49_3_Tepotzotlan_2026-05-19_1537_UTC-06.xlsx');
  });

  it('sin fecha ni planta no deja partes vacías', () => {
    expect(
      buildInspectionFileName({
        id: 7,
        plantName: 'Tepotzotlán',
        createdAt: null,
      }),
    ).toBe('RGOSGSST49_7_Tepotzotlan.xlsx');
    expect(buildInspectionFileName({ id: 7 })).toBe('RGOSGSST49_7.xlsx');
  });
});
