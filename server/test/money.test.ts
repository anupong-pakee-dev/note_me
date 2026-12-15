import { test } from 'node:test';
import assert from 'node:assert/strict';
import { amountToInput, guessAmount, parseAmount } from '../../shared/money.ts';

test('amounts parse to satang', () => {
  assert.equal(parseAmount('1,250.5'), 125050);
  assert.equal(parseAmount(' ฿ 45 '), 4500);
  assert.equal(parseAmount('0'), null);
  assert.equal(parseAmount('1.234'), null);
  assert.equal(parseAmount('abc'), null);
  assert.equal(parseAmount('9999999999.99'), null);
  assert.equal(amountToInput(125050), '1,250.50');
});

test('the amount a note is about is guessed from its text', () => {
  assert.equal(guessAmount('ค่าซ่อมรถ 2,500'), 250000);
  assert.equal(guessAmount('นัดอู่ 15/12 เวลา 10:30 จ่าย 1,800 บาท'), 180000);
  assert.equal(guessAmount('2 ชิ้น ราคา ฿99.50'), 9950);
  assert.equal(guessAmount('lunch 120 baht for 3 people'), 12000);
  assert.equal(guessAmount('ซื้อนม 2 กล่อง'), 200);
  assert.equal(guessAmount('ไม่มีตัวเลข'), null);
  assert.equal(guessAmount('2026-12-15'), null);
  assert.equal(guessAmount('ออม ธ.ค. 2569 · ฿10,000.00'), 1000000);
  assert.equal(guessAmount('Save Jan 2027 · ฿2,500.00'), 250000);
  assert.equal(guessAmount('นม 45'), 4500);
});
