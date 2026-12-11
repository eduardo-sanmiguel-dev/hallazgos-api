import { resolveTimeZone, toWallClock } from './timezone.js';

/** Lee fechas ISO y rechaza días que no existen (p. ej. 2026-02-30). */
const parseDate = (value: string | Date): Date => {
  if (value instanceof Date) return value;
  if (value === undefined) return new Date();
  if (value === null || value === '') return new Date(NaN);

  const calendar = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?(?=$|[T ])/.exec(value);
  if (calendar) {
    const year = Number(calendar[1]);
    const month = Number(calendar[2] ?? 1);
    const day = Number(calendar[3] ?? 1);
    const lastDay = new Date(0);
    lastDay.setUTCFullYear(year, month, 0);
    if (month < 1 || month > 12 || day < 1 || day > lastDay.getUTCDate()) {
      return new Date(NaN);
    }
  }

  return new Date(value);
};

// Nombres fijos: el mes sale del mismo cálculo que el día y la hora.
const MONTHS = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
];

/**
 * Fecha y hora en español para correos y PDF ("10 de diciembre de 2026 9:06"),
 * en la zona horaria de la planta (manufacturing_plant."timeZone"), nunca en
 * la del servidor.
 */
export const formatDateTime = (
  value: string | Date,
  timeZone: string | null | undefined,
): string => {
  const date = parseDate(value);
  if (Number.isNaN(date.getTime())) return 'Fecha inválida';

  const wall = toWallClock(date, resolveTimeZone(timeZone));
  const year = String(wall.year).padStart(4, '0');
  const minutes = String(wall.minute).padStart(2, '0');
  return `${wall.day} de ${MONTHS[wall.month - 1]} de ${year} ${wall.hour}:${minutes}`;
};

/** Componentes de la duración: las horas no incluyen los días completos. */
export const durantionToTime = (startDate: Date, endDate: Date): string => {
  const milliseconds =
    parseDate(endDate).getTime() - parseDate(startDate).getTime();
  const hours = Math.trunc(milliseconds / 3_600_000) % 24;
  const minutes = Math.trunc(milliseconds / 60_000) % 60;
  const seconds = Math.trunc(milliseconds / 1_000) % 60;
  return `${hours ? hours + 'h' : ''} ${minutes ? minutes + 'm' : ''} ${
    seconds ? seconds + 's' : ''
  }`;
};
