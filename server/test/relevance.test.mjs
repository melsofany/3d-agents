import test from 'node:test';
import assert from 'node:assert/strict';
import { filterResults, queryTokens, scoreResult } from '../relevance.js';

const noise = [
  { title: 'نجوى فؤاد', url: 'https://ar.wikipedia.org/wiki/x', domain: 'ar.wikipedia.org',
    snippet: '1984: الطماعين 1986: رغبة وحقد وانتقام 1986: بكرة أحلى من النهاردة' },
  { title: 'العدوان الثلاثي', url: 'https://ar.wikipedia.org/wiki/y', domain: 'ar.wikipedia.org',
    snippet: 'تعويض المساهمين بقيمة الأسهم مقدرة بحسب سعر الإقفال السابق' }
];

const gold = [
  { title: 'سعر الذهب اليوم في مصر', url: 'https://www.goldprice.org/ar/eg', domain: 'goldprice.org',
    snippet: 'سعر جرام الذهب عيار 21 اليوم بالجنيه المصري' }
];

test('the exact production bug: an unrelated article is not an answer', () => {
  assert.deepEqual(filterResults(noise, 'سعر الذهب النهاردة'), []);
});

test('a result that is about the question survives', () => {
  const kept = filterResults(gold, 'سعر الذهب النهاردة');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].domain, 'goldprice.org');
});

test('one weak snippet hit never carries a two-word question', () => {
  const one = [{ title: 'العدوان الثلاثي', domain: 'ar.wikipedia.org', snippet: 'سعر الإقفال السابق' }];
  assert.deepEqual(filterResults(one, 'سعر الذهب'), []);
});

test('two words in a snippet and none in the title is still noise', () => {
  const film = [{ title: '3 لصوص (فلم)', domain: 'ar.wikipedia.org', snippet: 'الفيلم بيحكي عن سعر الذهب في السوق' }];
  assert.deepEqual(filterResults(film, 'سعر الذهب النهاردة'), []);
});

test('a title hit is enough for a short question', () => {
  assert.equal(filterResults([{ title: 'سعر الذهب', domain: 'e.com', snippet: '' }], 'سعر الذهب').length, 1);
});

test('english questions work the same way', () => {
  const rows = [
    { title: 'Gold price today', domain: 'kitco.com', snippet: 'spot gold' },
    { title: 'Weather in Cairo', domain: 'example.com', snippet: 'sunny' }
  ];
  const kept = filterResults(rows, 'gold price today');
  assert.equal(kept.length, 1);
  assert.equal(kept[0].domain, 'kitco.com');
});

test('one site is not repeated more than twice', () => {
  const rows = [1, 2, 3].map((n) => ({ title: 'سعر الذهب ' + n, domain: 'a.com', snippet: 'سعر الذهب' }));
  assert.equal(filterResults(rows, 'سعر الذهب').length, 2);
});

test('a question of filler words matches nothing rather than everything', () => {
  assert.deepEqual(queryTokens('النهاردة دلوقتي'), []);
  assert.deepEqual(filterResults(gold, 'النهاردة دلوقتي'), []);
});

test('the definite article does not break the match', () => {
  assert.equal(scoreResult({ title: 'الذهب', domain: 'x.com', snippet: '' }, ['ذهب']).strong, 1);
});

test('nothing in, nothing out', () => {
  assert.deepEqual(filterResults([], 'سعر الذهب'), []);
  assert.deepEqual(filterResults(null, 'سعر الذهب'), []);
});
