import {
  toWallClock,
  wallClockToInstant,
  getOffsetMinutes,
  resolveTimeZone,
  isValidTimeZone,
  parseDayBoundary,
} from './timezone.js';
describe('zonas horarias de plantas', () => {
  it('distingue el cambio de día en México y Colombia', () => {
    const instant = new Date('2026-10-21T05:30:00Z');
    expect(toWallClock(instant, 'America/Mexico_City')).toEqual({
      year: 2026,
      month: 10,
      day: 20,
      hour: 23,
      minute: 30,
      second: 0,
    });
    expect(toWallClock(instant, 'America/Bogota')).toEqual({
      year: 2026,
      month: 10,
      day: 21,
      hour: 0,
      minute: 30,
      second: 0,
    });
  });
  it.each(['2026-01-15T12:00:00Z', '2026-07-15T12:00:00Z'])(
    'convierte sin depender de la TZ del proceso: %s',
    (iso) => {
      for (const zone of [
        'America/Mexico_City',
        'America/Bogota',
        'America/New_York',
      ])
        expect(
          wallClockToInstant(
            toWallClock(new Date(iso), zone),
            zone,
          ).toISOString(),
        ).toBe(iso.replace('Z', '.000Z'));
    },
  );
  it('aplica desfases IANA históricos y de media hora', () => {
    expect(
      getOffsetMinutes(new Date('2026-10-21T00:00:00Z'), 'America/Bogota'),
    ).toBe(-300);
    expect(
      getOffsetMinutes(new Date('2026-10-21T00:00:00Z'), 'Asia/Kolkata'),
    ).toBe(330);
  });
  it('usa México para una zona ausente o inválida', () => {
    expect(isValidTimeZone('invalid/zone')).toBe(false);
    expect(isValidTimeZone(null)).toBe(false);
    expect(resolveTimeZone(null)).toBe('America/Mexico_City');
    expect(resolveTimeZone('America/Bogota')).toBe('America/Bogota');
  });
});

describe('parseDayBoundary (días de los filtros en la zona de la planta)', () => {
  it('inicio y fin del día en la zona indicada', () => {
    expect(
      parseDayBoundary(
        '03/03/2026',
        'La fecha',
        'America/Mexico_City',
      ).toISOString(),
    ).toBe('2026-03-03T06:00:00.000Z');
    expect(
      parseDayBoundary(
        '03/03/2026',
        'La fecha',
        'America/Bogota',
        true,
      ).toISOString(),
    ).toBe('2026-03-04T04:59:59.999Z');
    expect(
      parseDayBoundary('31/12/2026', 'La fecha', 'UTC', true).toISOString(),
    ).toBe('2026-12-31T23:59:59.999Z');
  });

  it('una zona inválida usa la de México', () => {
    expect(
      parseDayBoundary('03/03/2026', 'La fecha', 'No/Existe').toISOString(),
    ).toBe('2026-03-03T06:00:00.000Z');
  });

  it.each(['2026-03-03', '3/3/2026', '31/02/2026', '00/01/2026', '01/13/2026'])(
    'responde 400 en español para %s',
    (value) => {
      expect(() =>
        parseDayBoundary(value, 'La fecha de inicio', 'UTC'),
      ).toThrow('La fecha de inicio debe tener el formato DD/MM/YYYY');
    },
  );

  it('responde 400 si no es texto', () => {
    expect(() =>
      parseDayBoundary(undefined as never, 'La fecha', 'UTC'),
    ).toThrow('La fecha debe tener el formato DD/MM/YYYY');
  });
});
