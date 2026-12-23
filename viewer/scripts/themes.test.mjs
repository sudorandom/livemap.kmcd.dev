import assert from 'node:assert/strict';
import test from 'node:test';
import {
  nextThemeSelection,
  readThemeSelectionFromUrl,
  resolveActiveTheme,
  resolveCalendarTheme,
} from '../src/engine/themes.ts';

test('calendar schedule enables snow in Dec-Feb and normal in Mar-Nov', () => {
  assert.equal(resolveCalendarTheme(new Date(2026, 11, 1)), 'snow'); // Dec 1
  assert.equal(resolveCalendarTheme(new Date(2026, 11, 25)), 'snow'); // Dec 25
  assert.equal(resolveCalendarTheme(new Date(2026, 11, 31)), 'snow'); // Dec 31
  assert.equal(resolveCalendarTheme(new Date(2027, 0, 15)), 'snow'); // Jan 15
  assert.equal(resolveCalendarTheme(new Date(2027, 1, 28)), 'snow'); // Feb 28
  assert.equal(resolveCalendarTheme(new Date(2027, 2, 1)), 'normal'); // Mar 1
  assert.equal(resolveCalendarTheme(new Date(2027, 6, 4)), 'normal'); // Jul 4
  assert.equal(resolveCalendarTheme(new Date(2027, 10, 30)), 'normal'); // Nov 30
});

test('URL overrides and manual cycling work as expected', () => {
  assert.equal(readThemeSelectionFromUrl(''), 'auto');
  assert.equal(readThemeSelectionFromUrl('?theme=snow'), 'snow');
  assert.equal(readThemeSelectionFromUrl('?theme=christmas'), 'christmas');
  assert.equal(readThemeSelectionFromUrl('?theme=normal'), 'normal');
  assert.equal(readThemeSelectionFromUrl('?christmas=1'), 'christmas');
  assert.equal(readThemeSelectionFromUrl('?snow=0'), 'normal');

  const july = new Date(2027, 6, 1);
  assert.equal(resolveActiveTheme('auto', july), 'normal');
  assert.equal(resolveActiveTheme('snow', july), 'snow');
  assert.equal(resolveActiveTheme('christmas', july), 'christmas');

  assert.equal(nextThemeSelection('auto'), 'snow');
  assert.equal(nextThemeSelection('snow'), 'christmas');
  assert.equal(nextThemeSelection('christmas'), 'normal');
  assert.equal(nextThemeSelection('normal'), 'auto');
});
