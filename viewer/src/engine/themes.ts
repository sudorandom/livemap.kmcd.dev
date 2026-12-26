/**
 * Reusable calendar-based visual themes for livemap.kmcd.dev.
 *
 * Schedule:
 *   - December 24–25:   'snow'
 *   - Rest of the year: 'normal'
 *
 * Themes can also be forced via `?theme=normal|snow|christmas|auto`
 * or cycled live with the `T` keyboard shortcut.
 */

export type ThemeId = 'normal' | 'snow' | 'christmas';
export type ThemeSelection = 'auto' | ThemeId;

export interface ThemeMeta {
  id: ThemeId;
  label: string;
  className: string;
  hasSnow: boolean;
}

export const THEME_ORDER: readonly ThemeSelection[] = ['auto', 'snow', 'christmas', 'normal'];

export const THEME_META: Record<ThemeId, ThemeMeta> = {
  normal: {
    id: 'normal',
    label: 'NORMAL',
    className: '',
    hasSnow: false,
  },
  snow: {
    id: 'snow',
    label: 'SNOW',
    className: 'theme-snow',
    hasSnow: true,
  },
  christmas: {
    id: 'christmas',
    label: 'CHRISTMAS',
    className: 'theme-snow theme-christmas',
    hasSnow: true,
  },
};

export function resolveCalendarTheme(now: Date = new Date()): ThemeId {
  const month = now.getMonth(); // 0 = Jan, ..., 11 = Dec
  const day = now.getDate();
  if (month === 11 && (day === 24 || day === 25)) {
    return 'snow';
  }
  return 'normal';
}

export function resolveActiveTheme(
  selection: ThemeSelection,
  now: Date = new Date(),
): ThemeId {
  return selection === 'auto' ? resolveCalendarTheme(now) : selection;
}

export function nextThemeSelection(current: ThemeSelection): ThemeSelection {
  const idx = THEME_ORDER.indexOf(current);
  return THEME_ORDER[(idx + 1) % THEME_ORDER.length];
}

export function readThemeSelectionFromUrl(
  search: string = typeof window !== 'undefined' ? window.location.search : '',
): ThemeSelection {
  const params = new URLSearchParams(search);
  const raw = params.get('theme')?.trim().toLowerCase();
  if (raw === 'auto' || raw === 'normal' || raw === 'snow' || raw === 'christmas') {
    return raw;
  }
  if (raw === 'xmas') return 'christmas';
  if (raw === 'winter') return 'snow';

  const xmas = params.get('christmas') ?? params.get('xmas');
  if (xmas !== null) {
    const v = xmas.trim().toLowerCase();
    if (v === '' || v === '1' || v === 'true' || v === 'yes' || v === 'on') return 'christmas';
    if (v === '0' || v === 'false' || v === 'no' || v === 'off') return 'normal';
  }

  const snow = params.get('snow');
  if (snow !== null) {
    const v = snow.trim().toLowerCase();
    if (v === '' || v === '1' || v === 'true' || v === 'yes' || v === 'on') return 'snow';
    if (v === '0' || v === 'false' || v === 'no' || v === 'off') return 'normal';
  }

  return 'auto';
}
