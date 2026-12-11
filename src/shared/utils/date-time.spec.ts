import { durantionToTime, formatDateTime } from './date-time.js';

describe('formatDateTime', () => {
  it('muestra el instante en la zona de la planta, sin segundos', () => {
    const date = new Date('2026-10-20T20:30:45Z');
    const instant = date.getTime();
    expect(formatDateTime(date, 'America/Mexico_City')).toBe(
      '20 de octubre de 2026 14:30',
    );
    expect(formatDateTime(date, 'America/Bogota')).toBe(
      '20 de octubre de 2026 15:30',
    );
    expect(date.getTime()).toBe(instant);
  });

  it('plantas del mismo país con zonas distintas', () => {
    const date = new Date('2026-03-09T20:15:00Z');
    expect(formatDateTime(date, 'America/Cancun')).toBe(
      '9 de marzo de 2026 15:15',
    );
    expect(formatDateTime(date, 'America/Tijuana')).toBe(
      '9 de marzo de 2026 13:15',
    );
  });

  it('el cambio de día depende de la zona', () => {
    const date = new Date('2026-10-21T04:30:00Z');
    expect(formatDateTime(date, 'America/Mexico_City')).toBe(
      '20 de octubre de 2026 22:30',
    );
    expect(formatDateTime(date, 'UTC')).toBe('21 de octubre de 2026 4:30');
  });

  it('sin zona (o una inválida) usa la de México', () => {
    const date = new Date('2026-10-20T14:05:00Z');
    expect(formatDateTime(date, null)).toBe('20 de octubre de 2026 8:05');
    expect(formatDateTime(date, 'No/Existe')).toBe(
      '20 de octubre de 2026 8:05',
    );
  });

  // Los nombres fijos coinciden con los que daba Intl.DateTimeFormat('es').
  it.each(Array.from({ length: 12 }, (_, month) => month))(
    'mes %i con el mismo nombre que Intl en español',
    (month) => {
      const date = new Date(Date.UTC(2026, month, 15, 8, 5));
      const name = new Intl.DateTimeFormat('es', {
        month: 'long',
        timeZone: 'UTC',
      }).format(date);
      expect(formatDateTime(date, 'UTC')).toBe(`15 de ${name} de 2026 8:05`);
    },
  );

  it('acepta solo año o año y mes (inicio en UTC)', () => {
    expect(formatDateTime('2026', 'UTC')).toBe('1 de enero de 2026 0:00');
    expect(formatDateTime('2026-10', 'UTC')).toBe('1 de octubre de 2026 0:00');
  });

  it('acepta texto ISO con zona', () => {
    expect(formatDateTime('2026-10-20T23:30:00-05:00', 'America/Bogota')).toBe(
      '20 de octubre de 2026 23:30',
    );
  });

  it.each([
    '',
    'no-es-fecha',
    '2026-02-29',
    '2026-02-30T10:00:00',
    '2026-13-01',
  ])('conserva el mensaje para una fecha inválida: %s', (value) => {
    expect(formatDateTime(value, 'UTC')).toBe('Fecha inválida');
  });

  it('admite objetos Date inválidos sin lanzar errores', () => {
    expect(formatDateTime(new Date(NaN), 'UTC')).toBe('Fecha inválida');
  });
});

describe('durantionToTime', () => {
  it.each([
    [0, '  '],
    [1, '  1s'],
    [60, ' 1m '],
    [3600, '1h  '],
    [3661, '1h 1m 1s'],
    [86400, '  '],
    [90061, '1h 1m 1s'],
    [-3661, '-1h -1m -1s'],
    [-90061, '-1h -1m -1s'],
    [1.999, '  1s'],
    [-1.999, '  -1s'],
  ])(
    'conserva componentes y espacios para %s segundos',
    (seconds, expected) => {
      const start = new Date('2026-10-20T00:00:00Z');
      const end = new Date(start.getTime() + seconds * 1000);
      expect(durantionToTime(start, end)).toBe(expected);
    },
  );

  it('usa el tiempo transcurrido real entre fechas con distinto desfase', () => {
    expect(
      durantionToTime(
        new Date('2026-03-08T01:30:00-05:00'),
        new Date('2026-03-08T03:30:00-04:00'),
      ),
    ).toBe('1h  ');
  });

  it('no rompe los correos cuando una fecha es inválida', () => {
    expect(durantionToTime(new Date(NaN), new Date())).toBe('  ');
    expect(durantionToTime(new Date(), new Date(NaN))).toBe('  ');
  });
});
