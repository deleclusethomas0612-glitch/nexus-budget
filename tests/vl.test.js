import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseLast } from '../api/vl.js';

const banner = '<div class="c-ticker"><span class="c-instrument c-instrument--last" data-ist-last>8 381,81</span></div>';
const face = '<div class="c-faceplate__price c-faceplate__price--inline"><span class="c-instrument c-instrument--last" data-ist-last>120,77</span><span class="c-faceplate__price-currency"> EUR</span></div>';

test('lit le cours du fonds, pas celui du CAC 40 du bandeau placé avant', () => {
  assert.equal(parseLast(banner + face), 120.77);
});

test('page sans bloc du fonds → null (jamais un autre cours de la page)', () => {
  assert.equal(parseLast(banner), null);
});

test('format français avec milliers', () => {
  assert.equal(parseLast(face.replace('120,77', '1 234,5')), 1234.5);
});
