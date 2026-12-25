import { describe, expect, it } from 'vitest';
import { formatRatio, formatSavings, formatSize, formatTime, normalizeLanguage, normalizeTheme, serverError, translate } from '../client/i18n.js';

describe('Studio language and theme', () => {
  it('uses Russian and dark mode for missing or invalid preferences', () => {
    expect(normalizeLanguage(null)).toBe('ru');
    expect(normalizeLanguage('de')).toBe('ru');
    expect(normalizeLanguage('en')).toBe('en');
    expect(normalizeTheme(null)).toBe('dark');
    expect(normalizeTheme('light')).toBe('light');
    expect(normalizeTheme('unknown')).toBe('dark');
  });
  it('translates labels and inserts size limits', () => {
    expect(translate('ru', 'limit', { n: 102 })).toContain('102 MiB');
    expect(translate('en', 'actionDecompress')).toBe('Decompress file');
    expect(translate('en', 'tooLarge', { n: 100 })).toBe('The file exceeds the 100 MiB limit.');
  });
  it('formats byte sizes, ratios and time for both languages', () => {
    expect(formatSize(7, 'ru')).toBe('7 Б');
    expect(formatSize(7, 'en')).toBe('7 B');
    expect(formatSize(1536, 'ru')).toBe('1,5 KiB');
    expect(formatSize(1536, 'en')).toBe('1.5 KiB');
    expect(formatRatio(2000, 1000, 'ru')).toBe('2,000×');
    expect(formatRatio(2000, 1000, 'en')).toBe('2.000×');
    expect(formatTime(1500, 'ru')).toBe('1,50 с');
    expect(formatTime(1500, 'en')).toBe('1.50 s');
  });
  it('handles empty originals and archives that grow', () => {
    expect(formatRatio(0, 45, 'en')).toBe('—');
    expect(formatRatio(1, 0, 'en')).toBe('—');
    expect(formatRatio(10, 50, 'en')).toBe('0.200×');
    expect(formatSavings(0, 45, 'en')).toBe('+45 B');
    expect(formatSavings(100, 120, 'en')).toBe('20 %');
  });
  it('translates API errors and falls back without exposing unknown messages in English', () => {
    expect(serverError('ru', 400, 'CHECKSUM_MISMATCH', 'Архив повреждён.')).toBe('Архив повреждён.');
    expect(serverError('en', 400, 'CHECKSUM_MISMATCH', 'Архив повреждён.')).toContain('SHA-256');
    expect(serverError('en', 502, 'unknown', 'proxy')).toContain('502');
    expect(serverError('en', 500, 'toString', 'unknown')).toContain('500');
  });
});
