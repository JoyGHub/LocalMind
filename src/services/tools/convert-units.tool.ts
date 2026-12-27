import { ToolDefinition } from './tool.interface';
import { createUnit, unit } from 'mathjs';

const SUPERSCRIPT_DIGITS: Record<string, string> = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁻': '-',
  '⁺': '+',
};

let physicsUnitsRegistered = false;

function ensurePhysicsUnits(): void {
  if (physicsUnitsRegistered) return;
  physicsUnitsRegistered = true;

  const extraUnits: Array<[string, { definition: string; prefixes?: 'none' | 'short' | 'long' | 'binary_short' | 'binary_long' }]> = [
    ['cal', { definition: '4.184 J', prefixes: 'short' }],
    ['gauss', { definition: '1e-4 T', prefixes: 'short' }],
    ['rpm', { definition: `${Math.PI / 30} rad/s`, prefixes: 'none' }],
  ];

  for (const [name, options] of extraUnits) {
    try {
      createUnit(name, options);
    } catch {
      // Already registered in mathjs
    }
  }
}

const TEMPERATURE_ONLY_UNITS = new Set([
  'degc',
  'degf',
  'degr',
  '°c',
  '°f',
  '°r',
  'celsius',
  'fahrenheit',
  'kelvin',
  'kelvins',
  'rankine',
  'deg c',
  'deg f',
  'deg r',
  'degree c',
  'degrees c',
  'degree f',
  'degrees f',
  'degree celsius',
  'degrees celsius',
  'degree fahrenheit',
  'degrees fahrenheit',
]);

const EXACT_UNIT_ALIASES: Record<string, string> = {
  '°c': 'degC',
  'celsius': 'degC',
  'deg c': 'degC',
  'degree c': 'degC',
  'degrees c': 'degC',
  'degree celsius': 'degC',
  'degrees celsius': 'degC',
  '°f': 'degF',
  'fahrenheit': 'degF',
  'deg f': 'degF',
  'degree f': 'degF',
  'degrees f': 'degF',
  'degree fahrenheit': 'degF',
  'degrees fahrenheit': 'degF',
  'k': 'K',
  'kelvin': 'K',
  'kelvins': 'K',
  '°r': 'degR',
  'rankine': 'degR',
  'deg r': 'degR',
  '°': 'deg',
  'degree': 'deg',
  'degrees': 'deg',
  'radian': 'rad',
  'radians': 'rad',
  'mph': 'mi/h',
  'kph': 'km/h',
  'kmh': 'km/h',
  'kmph': 'km/h',
  'mps': 'm/s',
  'fps': 'ft/s',
  'sec': 's',
  'secs': 's',
  'second': 's',
  'seconds': 's',
  'mins': 'min',
  'minute': 'min',
  'minutes': 'min',
  'hr': 'h',
  'hrs': 'h',
  'hour': 'h',
  'hours': 'h',
  'liter': 'L',
  'liters': 'L',
  'litre': 'L',
  'litres': 'L',
  'milliliter': 'mL',
  'milliliters': 'mL',
  'millilitre': 'mL',
  'millilitres': 'mL',
  'newton': 'N',
  'newtons': 'N',
  'joule': 'J',
  'joules': 'J',
  'watt': 'W',
  'watts': 'W',
  'pascal': 'Pa',
  'pascals': 'Pa',
  'hertz': 'Hz',
  'volt': 'V',
  'volts': 'V',
  'amp': 'A',
  'amps': 'A',
  'ampere': 'A',
  'amperes': 'A',
  'ohms': 'ohm',
  'coulomb': 'C',
  'coulombs': 'C',
  'farad': 'F',
  'farads': 'F',
  'henry': 'H',
  'henries': 'H',
  'weber': 'Wb',
  'webers': 'Wb',
  'tesla': 'T',
  'teslas': 'T',
  'calorie': 'cal',
  'calories': 'cal',
  'kilocalorie': 'kcal',
  'kilocalories': 'kcal',
  'electronvolt': 'eV',
  'electronvolts': 'eV',
  'angstroms': 'angstrom',
};

function isTemperatureHint(rawUnit: string): boolean {
  const trimmed = rawUnit.trim();
  const lower = trimmed.toLowerCase();
  return (
    TEMPERATURE_ONLY_UNITS.has(lower) ||
    trimmed === 'K' ||
    lower === 'c' ||
    lower === 'f'
  );
}

export function normalizeUnitName(rawUnit: string, pairedUnit = ''): string {
  const trimmed = String(rawUnit ?? '').trim();
  if (!trimmed) return '';

  const lower = trimmed.toLowerCase();

  // Distinguish Celsius/Fahrenheit ("C"/"F") from SI Coulomb ("C") and Farad ("F")
  if (trimmed === 'c') return 'degC';
  if (trimmed === 'f') return 'degF';
  if (trimmed === 'C' && isTemperatureHint(pairedUnit)) return 'degC';
  if (trimmed === 'F' && isTemperatureHint(pairedUnit)) return 'degF';

  if (EXACT_UNIT_ALIASES[lower]) {
    return EXACT_UNIT_ALIASES[lower];
  }

  // Normalize Unicode physics symbols & superscripts in compound units (e.g. "m/s²", "m·s⁻²", "µF", "kΩ", "Å")
  return trimmed
    .replace(/[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+/g, match => {
      const ascii = Array.from(match)
        .map(ch => SUPERSCRIPT_DIGITS[ch] ?? ch)
        .join('');
      return `^${ascii}`;
    })
    .replace(/[µμ]/g, 'u')
    .replace(/[ΩΩ]/g, 'ohm')
    .replace(/[ÅÅ]/g, 'angstrom')
    .replace(/[·⋅×]/g, '*')
    .replace(/[−–—]/g, '-')
    .replace(/°(?![cCfFrR]\b)/g, 'deg');
}

export function formatConvertedNumber(raw: number): number {
  if (!Number.isFinite(raw) || raw === 0) return 0;
  // Remove IEEE-754 trailing float noise (e.g. 5.000000000000001e-7 -> 5e-7, 999.9999999999999 -> 1000)
  // without truncating tiny or huge scientific/physics values to zero.
  return Number(raw.toPrecision(10));
}

export const convertUnitsTool: ToolDefinition = {
  name: 'convert_units',
  description:
    'Converts measurements between SI, Imperial, and physics units with full scientific precision. Supports length/area/volume (nm, um/µm, mm, cm, m, km, in, ft, mi, angstrom, m^2, cm^3, m^3, L, mL, gal), mass/density (mg, g, kg, lb, oz, g/cm^3, kg/m^3), time/frequency (ns, us, ms, s, min, h, Hz, kHz, MHz, GHz), kinematics (m/s, km/h, mph, m/s^2, ft/s^2), force/energy/power/pressure (N, kN, lbf, J, kJ, MJ, eV, keV, MeV, kWh, cal, kcal, BTU, W, kW, hp, Pa, kPa, MPa, bar, atm, mmHg, torr, psi), electricity/magnetism (V, mV, kV, A, mA, uA, ohm/Ω, kohm, C, F, uF, nF, pF, H, Wb, T, gauss), temperature (degC, degF, K), and angles/rotation (deg, rad, rpm).',
  parameters: {
    type: 'object',
    properties: {
      value: {
        type: 'number',
        description: 'The numeric value to convert (e.g., 100, 5.5, 500).',
      },
      from_unit: {
        type: 'string',
        description: 'The source unit identifier (e.g., "kg", "nm", "km/h", "m/s^2", "eV", "pF", "kΩ", "atm", "degC").',
      },
      to_unit: {
        type: 'string',
        description: 'The target unit identifier to convert into (e.g., "lb", "m", "m/s", "ft/s^2", "J", "F", "ohm", "Pa", "K").',
      },
    },
    required: ['value', 'from_unit', 'to_unit'],
  },
  execute: async (args: { value: number; from_unit: string; to_unit: string }) => {
    try {
      ensurePhysicsUnits();

      const from = normalizeUnitName(args.from_unit, args.to_unit);
      const to = normalizeUnitName(args.to_unit, args.from_unit);

      const resultUnit = unit(args.value, from).to(to);
      const convertedValue = formatConvertedNumber(resultUnit.toNumber());

      return {
        original_value: args.value,
        from_unit: args.from_unit,
        converted_value: convertedValue,
        to_unit: args.to_unit,
        formatted_string: resultUnit.format({ precision: 10 }),
      };
    } catch (error: any) {
      return {
        error: `Failed to convert ${args.value} ${args.from_unit} to ${args.to_unit}. Ensure both units belong to the same physical dimension (e.g. you cannot convert mass to length). Details: ${error.message}`,
      };
    }
  },
};
