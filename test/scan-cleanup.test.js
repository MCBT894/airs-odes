import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanScan, findMissedLines } from '../src/scan-cleanup.js';

test('scan cleanup turns uneven paper and light bleed-through white while retaining dark ink', () => {
  const width = 191;
  const height = 93;
  const data = new Uint8ClampedArray(width * height * 4);
  function set(x, y, brightness) {
    data.set([brightness, brightness, brightness, 255], 4 * (y * width + x));
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      set(x, y, 145 + Math.round(x / 6));
    }
  }
  for (let x = 15; x < 175; x++) {
    set(x, 50, 135 + Math.round(x / 6));
    set(x, 70, 45);
  }

  const gray = cleanScan({ data, width, height });
  assert.equal(gray.length, width * height);
  assert.ok(gray.subarray(50 * width, 51 * width).every((pixel) => pixel === 255));
  assert.ok(gray.subarray(70 * width + 15, 70 * width + 175).every((pixel) => pixel === 0));
  assert.deepEqual([...data.subarray(0, 4)], [255, 255, 255, 255]);
});

test('line recovery isolates dark titles outside existing text boxes', () => {
  const width = 200;
  const height = 100;
  const gray = new Uint8Array(width * height).fill(255);
  for (let y = 12; y < 32; y++) gray.fill(0, y * width + 30, y * width + 140);
  gray[15 * width + 190] = 0;
  for (let y = 62; y < 70; y++) gray.fill(0, y * width + 30, y * width + 140);
  assert.deepEqual(findMissedLines(gray, width, height, [{ bbox: { y0: 62, y1: 70 } }]),
    [{ left: 25, top: 7, width: 120, height: 30 }]);
});
