import { test } from 'node:test';
import assert from 'node:assert/strict';
import { autoDecimals, formatParts, formatValue, meets, scaled, thresholdLines, toNumber, toneFor, type ValueFormat } from './format.ts';

const f = (o: Partial<ValueFormat> = {}): ValueFormat => ({ decimals: -1, prefix: '', unit: '', scale: 'none', locale: 'en', ...o });

test('numbers come with fewer decimals as they grow', () => {
  assert.equal(formatValue(0.2843, f()), '0.284');
  assert.equal(formatValue(28.43, f()), '28.4');
  assert.equal(formatValue(2843.5, f()), '2,844');
  assert.equal(formatValue(2843.5, f({ decimals: 2 })), '2,843.50');
  assert.equal(formatValue(0, f()), '0');
  assert.equal(autoDecimals(-12.5), 1);
});

test('scales turn base units into readable ones', () => {
  assert.equal(formatValue(0.4234, f({ scale: 'ratio' })), '42.3%');
  assert.equal(formatValue(1.5 * 1024 ** 3, f({ scale: 'bytes' })), '1.5 GiB');
  assert.equal(formatValue(12.4 * 1024 ** 2, f({ scale: 'bytes', unit: '/s' })), '12.4 MiB/s');
  assert.equal(formatValue(0.312, f({ scale: 'seconds' })), '312 ms');
  assert.equal(formatValue(0.000_42, f({ scale: 'seconds' })), '420 µs');
  assert.equal(formatValue(75, f({ scale: 'seconds' })), '1.25 min');
  assert.equal(formatValue(2 * 86_400, f({ scale: 'seconds' })), '2 d');
  assert.equal(formatValue(1_234_567, f({ scale: 'short' })), '1.23M');
  assert.equal(formatValue(1834, f({ scale: 'short', unit: 'msgs' })), '1.83k msgs');
  assert.deepEqual(scaled(-2048, 'bytes'), [-2, 'KiB']);
});

test('the language writes the number; the unit stays', () => {
  assert.equal(formatValue(0.4234, f({ scale: 'ratio', locale: 'es' })), '42,3%');
  assert.equal(formatValue(1834.5, f({ locale: 'de', decimals: 1, unit: 'req/s' })), '1.834,5 req/s');
  assert.equal(formatValue(5, f({ prefix: '$', decimals: 2 })), '$5.00');
});

test("Prometheus' NaN and infinities, and no value at all", () => {
  assert.equal(formatValue(Number.NaN, f({ unit: 'ms' })), '–');
  assert.equal(formatValue(Number.POSITIVE_INFINITY, f()), '∞');
  assert.equal(formatValue(Number.NEGATIVE_INFINITY, f()), '−∞');
  assert.equal(formatValue(undefined, f()), '—');
  assert.deepEqual(formatParts(0.5, f({ scale: 'seconds' })), { number: '500', unit: 'ms', tight: false });
  assert.deepEqual(formatParts(0.5, f({ scale: 'ratio' })), { number: '50', unit: '%', tight: true });
});

test('thresholds: the first rule that holds wins, as in the JSON widget', () => {
  const rules = [
    { when: '>= 0.5', tone: 'alert' as const },
    { when: '>= 0.3', tone: 'warn' as const },
  ];
  assert.equal(toneFor(0.6, rules), 'alert');
  assert.equal(toneFor(0.31, rules), 'warn');
  assert.equal(toneFor(0.1, rules), undefined);
  assert.equal(toneFor(Number.NaN, rules), undefined);
  assert.equal(meets(0, '= 0'), true);
  assert.equal(meets(1, '!= 1'), false);
  assert.equal(meets(30, '30'), true);
  assert.equal(meets('up', '= UP'), true);
  assert.equal(meets(5, '< x'), false);
  assert.equal(toNumber(' 3 '), 3);
  assert.equal(toNumber('NaN'), undefined);
});

test('thresholds with a level become lines on a chart', () => {
  assert.deepEqual(thresholdLines([{ when: '>= 0.9', tone: 'alert' }, { when: '0.75', tone: 'warn' }, { when: '= 0', tone: 'alert' }, { when: '< 0.1', tone: 'ok' }]), [
    { value: 0.9, tone: 'alert' },
    { value: 0.75, tone: 'warn' },
  ]);
});
