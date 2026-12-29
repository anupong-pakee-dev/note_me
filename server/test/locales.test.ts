import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { LOCALES, localeFromHeader, toLocale } from '../src/core/locale.ts';
import { guessAmount, parseAmount } from '../../shared/money.ts';

const load = (l: string) => JSON.parse(readFileSync(new URL(`../../web/src/locales/${l}.json`, import.meta.url), 'utf8'));

/** "a.b" -> text; one entry per message, whatever its plural forms are called. */
function flat(o: Record<string, unknown>, path = '', out = new Map<string, string>()): Map<string, string> {
  for (const [k, v] of Object.entries(o)) {
    if (typeof v === 'object' && v !== null) flat(v as Record<string, unknown>, `${path}${k}.`, out);
    else out.set(path + k.replace(/_(one|other)$/, ''), String(v));
  }
  return out;
}
const values = (s: string) => [...new Set(s.match(/\{\{\w+\}\}|<\/?\d>/g) ?? [])].sort();

test('every language has the same messages with the same values in them', () => {
  const th = flat(load('th'));
  for (const l of LOCALES) {
    const other = flat(load(l));
    assert.deepEqual([...other.keys()].sort(), [...th.keys()].sort(), l);
    for (const [key, text] of other) {
      assert.ok(text.trim(), `${l} ${key} is empty`);
      assert.deepEqual(values(text), values(th.get(key)!), `${l} ${key}`);
    }
  }
});

test('the browser language decides until someone signs in; unknown ones become Thai', () => {
  assert.equal(localeFromHeader('ja-JP,ja;q=0.9,en;q=0.8'), 'ja');
  assert.equal(localeFromHeader('en-US,en;q=0.9'), 'en');
  assert.equal(localeFromHeader('fr'), 'th');
  assert.equal(localeFromHeader(undefined), 'th');
  assert.equal(toLocale('xx'), 'th');
});

test('amounts typed on a Japanese keyboard are understood', () => {
  assert.equal(parseAmount('１，２５０．５'), 125050);
  assert.equal(guessAmount('ランチ ３５０バーツ 12/5'), 35000);
});
