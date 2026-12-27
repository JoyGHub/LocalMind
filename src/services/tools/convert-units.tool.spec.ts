import { describe, expect, it } from '@jest/globals';
import { convertUnitsTool, formatConvertedNumber, normalizeUnitName } from './convert-units.tool';

describe('convertUnitsTool', () => {
  it('preserves scientific precision for very small and very large physics quantities', async () => {
    const nmToM = (await convertUnitsTool.execute({ value: 500, from_unit: 'nm', to_unit: 'm' })) as any;
    expect(nmToM.converted_value).toBe(5e-7);

    const evToJ = (await convertUnitsTool.execute({ value: 5, from_unit: 'eV', to_unit: 'J' })) as any;
    expect(evToJ.converted_value).toBeCloseTo(8.010882825e-19, 25);
    expect(evToJ.converted_value).toBeGreaterThan(0);

    const pfToF = (await convertUnitsTool.execute({ value: 100, from_unit: 'pF', to_unit: 'F' })) as any;
    expect(pfToF.converted_value).toBe(1e-10);

    const ghzToHz = (await convertUnitsTool.execute({ value: 2.4, from_unit: 'GHz', to_unit: 'Hz' })) as any;
    expect(ghzToHz.converted_value).toBe(2.4e9);

    expect(formatConvertedNumber(0)).toBe(0);
  });

  it('supports SI and physics units including kinematics, energy, pressure, electricity, magnetism, and rotation', async () => {
    const speed = (await convertUnitsTool.execute({ value: 108, from_unit: 'km/h', to_unit: 'm/s' })) as any;
    expect(speed.converted_value).toBe(30);

    const mph = (await convertUnitsTool.execute({ value: 60, from_unit: 'mph', to_unit: 'mi/h' })) as any;
    expect(mph.converted_value).toBe(60);

    const accel = (await convertUnitsTool.execute({ value: 9.81, from_unit: 'm/s²', to_unit: 'm·s⁻²' })) as any;
    expect(accel.converted_value).toBe(9.81);

    const kcal = (await convertUnitsTool.execute({ value: 1, from_unit: 'kcal', to_unit: 'J' })) as any;
    expect(kcal.converted_value).toBe(4184);

    const kwh = (await convertUnitsTool.execute({ value: 1, from_unit: 'kWh', to_unit: 'MJ' })) as any;
    expect(kwh.converted_value).toBe(3.6);

    const pressure = (await convertUnitsTool.execute({ value: 1, from_unit: 'atm', to_unit: 'Pa' })) as any;
    expect(pressure.converted_value).toBe(101325);

    const density = (await convertUnitsTool.execute({ value: 1, from_unit: 'g/cm³', to_unit: 'kg/m³' })) as any;
    expect(density.converted_value).toBe(1000);

    const resistance = (await convertUnitsTool.execute({ value: 4.7, from_unit: 'kΩ', to_unit: 'Ω' })) as any;
    expect(resistance.converted_value).toBe(4700);

    const magnetic = (await convertUnitsTool.execute({ value: 1, from_unit: 'T', to_unit: 'gauss' })) as any;
    expect(magnetic.converted_value).toBe(10000);

    const rotation = (await convertUnitsTool.execute({ value: 60, from_unit: 'rpm', to_unit: 'rad/s' })) as any;
    expect(rotation.converted_value).toBeCloseTo(2 * Math.PI, 6);

    const angle = (await convertUnitsTool.execute({ value: 180, from_unit: '°', to_unit: 'rad' })) as any;
    expect(angle.converted_value).toBeCloseTo(Math.PI, 6);
  });

  it('distinguishes Coulomb (C) and Farad (F) from Celsius (C) and Fahrenheit (F)', async () => {
    const temp = (await convertUnitsTool.execute({ value: 100, from_unit: 'C', to_unit: 'F' })) as any;
    expect(temp.converted_value).toBe(212);

    const tempK = (await convertUnitsTool.execute({ value: 0, from_unit: '°C', to_unit: 'K' })) as any;
    expect(tempK.converted_value).toBe(273.15);

    const charge = (await convertUnitsTool.execute({ value: 500, from_unit: 'µC', to_unit: 'C' })) as any;
    expect(charge.converted_value).toBe(0.0005);

    const capacitance = (await convertUnitsTool.execute({ value: 4.7, from_unit: 'µF', to_unit: 'F' })) as any;
    expect(capacitance.converted_value).toBe(4.7e-6);

    expect(normalizeUnitName('C', 'mC')).toBe('C');
    expect(normalizeUnitName('C', 'K')).toBe('degC');
    expect(normalizeUnitName('F', 'pF')).toBe('F');
    expect(normalizeUnitName('F', 'degC')).toBe('degF');
  });

  it('returns an error when dimensions are incompatible', async () => {
    const bad = (await convertUnitsTool.execute({ value: 10, from_unit: 'kg', to_unit: 'm' })) as any;
    expect(bad).toHaveProperty('error');
    expect(bad.error).toContain('Failed to convert');
  });
});
