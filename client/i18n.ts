export type Language = 'ru' | 'en';
export type Theme = 'dark' | 'light';

const ru = {
  heading: 'Сжатие файлов',
  subtitle: 'Быстрое сжатие и восстановление без потери данных.',
  description: 'Сжатие и распаковка файлов без потерь.',
  brand: 'ARXIV Turbo — главная',
  language: 'Язык', theme: 'Тема', light: 'Светлая тема', dark: 'Тёмная тема',
  workbench: 'Архиватор', operation: 'Операция', legend: 'Выбор файла и метода',
  compress: 'Сжать', decompress: 'Распаковать',
  drop: 'Перетащите файл сюда', dropArchive: 'Перетащите архив сюда',
  pickDevice: 'или выберите его на устройстве', archiveFormat: 'Файл в формате .sarc',
  choose: 'Выбрать файл', replace: 'Заменить файл', remove: 'Убрать',
  limit: 'Максимальный размер — {n} MiB',
  method: 'Метод сжатия', auto: 'Автоматически (Turbo)',
  autoNote: 'Выбираем наиболее подходящий алгоритм автоматически. Размер может увеличиться из-за заголовка.',
  lzNote: 'Собственный LZ77 с кодированием Хаффмана. При ручном выборе размер может увеличиться.',
  deflateNote: 'Стандартный DEFLATE. При ручном выборе размер может увеличиться.',
  rans: 'rANS — первые разности', rans2: 'rANS — вторые разности', segmented: 'Сегментное сжатие',
  ransNote: 'Для двоичных рядов целых чисел с повторяющимися шагами, до 8 MiB.',
  rans2Note: 'Для двоичных рядов целых чисел с постепенно меняющимся шагом, до 8 MiB.',
  segmentedNote: 'Для файлов от 64 KiB до 8 MiB с отдельными участками текста и двоичных данных.',
  unpack: 'Алгоритм определяется автоматически. Целостность проверяется по SHA-256.',
  actionCompress: 'Сжать файл', actionDecompress: 'Распаковать файл',
  result: 'Результат', waiting: 'Появится после обработки файла.',
  archiveReady: 'Архив готов', originalReady: 'Оригинал восстановлен',
  originalSize: 'Исходный размер', archiveSize: 'Размер архива',
  restoredSize: 'Восстановлено', ratio: 'Коэффициент', time: 'Время запроса',
  codec: 'Алгоритм', saving: 'Экономия', increase: 'Увеличение',
  integrity: 'Проверка целостности при распаковке.', verified: 'Проверка SHA-256 пройдена.',
  downloadArchive: 'Скачать архив', downloadOriginal: 'Скачать исходный файл',
  closeResult: 'Закрыть результат',
  loading: 'Загрузка…', processing: 'Обработка…', done: 'Готово. Результат можно скачать',
  failed: 'Операция не завершена',
  oneFile: 'Выберите ровно один файл. Папки и несколько файлов не поддерживаются.',
  tooLarge: 'Файл превышает лимит {n} MiB.',
  connection: 'Нет связи с сервером. Проверьте, что приложение запущено, и повторите запрос.',
  timeout: 'Время ожидания истекло. Повторите запрос.', aborted: 'Запрос прерван.',
  invalidName: 'Сервер вернул некорректное имя файла.',
  invalidMetadata: 'Сервер вернул некорректные метаданные результата.',
  invalidChecksum: 'Сервер не подтвердил проверку SHA-256.',
  generic: 'Не удалось обработать файл. Повторите операцию.',
  serverStatus: 'Ошибка сервера ({status}). Повторите операцию.',
} as const;
export type CopyKey = keyof typeof ru;
const en: Record<CopyKey, string> = {
  heading: 'File compression', subtitle: 'Fast, lossless compression and restoration.',
  description: 'Lossless file compression and decompression.', brand: 'ARXIV Turbo — home',
  language: 'Language', theme: 'Theme', light: 'Light theme', dark: 'Dark theme',
  workbench: 'Archiver', operation: 'Operation', legend: 'File and method selection',
  compress: 'Compress', decompress: 'Decompress',
  drop: 'Drag and drop your file', dropArchive: 'Drag and drop your archive',
  pickDevice: 'or select it on your device', archiveFormat: 'Archive in .sarc format',
  choose: 'Choose file', replace: 'Replace file', remove: 'Remove',
  limit: 'Maximum size — {n} MiB',
  method: 'Compression method', auto: 'Automatic (Turbo)',
  autoNote: 'Automatically selects the most suitable algorithm. Headers may increase the size.',
  lzNote: 'Custom LZ77 with Huffman coding. Manual selection may increase the size.',
  deflateNote: 'Standard DEFLATE. Manual selection may increase the size.',
  rans: 'rANS — first differences', rans2: 'rANS — second differences', segmented: 'Segmented compression',
  ransNote: 'For binary integer sequences with recurring steps, up to 8 MiB.',
  rans2Note: 'For binary integer sequences with gradually changing steps, up to 8 MiB.',
  segmentedNote: 'For files from 64 KiB to 8 MiB with distinct text and binary regions.',
  unpack: 'The algorithm is detected automatically. Integrity is verified with SHA-256.',
  actionCompress: 'Compress file', actionDecompress: 'Decompress file',
  result: 'Results', waiting: 'Available after file processing.',
  archiveReady: 'Archive ready', originalReady: 'Original restored',
  originalSize: 'Original size', archiveSize: 'Archive size',
  restoredSize: 'Restored size', ratio: 'Ratio', time: 'Request time',
  codec: 'Algorithm', saving: 'Saved', increase: 'Increase',
  integrity: 'Integrity verification on decompression.', verified: 'SHA-256 verification passed.',
  downloadArchive: 'Download archive', downloadOriginal: 'Download original file',
  closeResult: 'Close result',
  loading: 'Uploading…', processing: 'Processing…', done: 'Done. Your result is ready to download',
  failed: 'Operation failed',
  oneFile: 'Choose exactly one file. Folders and multiple files are not supported.',
  tooLarge: 'The file exceeds the {n} MiB limit.',
  connection: 'Cannot reach the server. Check that the application is running and try again.',
  timeout: 'The request timed out. Try again.', aborted: 'Request cancelled.',
  invalidName: 'The server returned an invalid file name.',
  invalidMetadata: 'The server returned invalid result metadata.',
  invalidChecksum: 'The server did not confirm SHA-256 verification.',
  generic: 'Could not process the file. Try again.',
  serverStatus: 'Server error ({status}). Try again.',
};
const dictionary: Record<Language, Record<CopyKey, string>> = { ru, en };
export function translate(language: Language, key: CopyKey, values?: Record<string, string | number>): string {
  return dictionary[language][key].replace(/\{(\w+)\}/g, (match, name: string) => String(values?.[name] ?? match));
}
export function normalizeLanguage(value: string | null): Language { return value === 'en' ? 'en' : 'ru'; }
export function normalizeTheme(value: string | null): Theme { return value === 'light' ? 'light' : 'dark'; }
export function locale(language: Language): string { return language === 'ru' ? 'ru-RU' : 'en-US'; }
export function formatSize(bytes: number, language: Language): string {
  if (bytes < 1024) return `${bytes.toLocaleString(locale(language))} ${language === 'ru' ? 'Б' : 'B'}`;
  const power = bytes < 1024 * 1024 ? 1 : 2;
  return `${(bytes / 1024 ** power).toLocaleString(locale(language), { maximumFractionDigits: 2 })} ${power === 1 ? 'KiB' : 'MiB'}`;
}
export function formatTime(ms: number, language: Language): string {
  return `${(ms / 1000).toLocaleString(locale(language), { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${language === 'ru' ? 'с' : 's'}`;
}
export function formatRatio(original: number, archive: number, language: Language): string {
  return original === 0 || archive === 0 ? '—' :
    `${(original / archive).toLocaleString(locale(language), { minimumFractionDigits: 3, maximumFractionDigits: 3 })}×`;
}
export function formatSavings(original: number, archive: number, language: Language): string {
  return original === 0 ? `+${formatSize(archive, language)}` :
    `${(Math.abs(1 - archive / original) * 100).toLocaleString(locale(language), { maximumFractionDigits: 1 })} %`;
}
const errors: Record<string, string> = {
  FILE_TOO_LARGE: 'The file exceeds the size limit (100 MiB for input, 102 MiB for archives).',
  ARCHIVE_TOO_LARGE: 'The archive exceeds the 102 MiB limit.',
  MULTIPART_REQUIRED: 'Send the file as multipart/form-data.',
  INVALID_FILE_FIELD: 'Exactly one file in the file field is required.',
  FILE_REQUIRED: 'Select one file.',
  INVALID_FIELD: 'Invalid compression method or request field.',
  INVALID_REQUEST: 'Invalid request. Exactly one file and valid multipart fields are required.',
  OCTET_STREAM_REQUIRED: 'Send the file bytes as application/octet-stream.',
  SERVER_BUSY: 'The server is processing another file. Try again when it finishes.',
  SERVER_CLOSING: 'The server is shutting down.',
  REQUEST_ABORTED: 'Request cancelled.',
  PROCESSING_TIMEOUT: 'File processing timed out.',
  WORKER_FAILED: 'File processing failed. Try again.',
  INVALID_LZ: 'Corrupted LZ/Huffman data.',
  INVALID_RLE: 'Corrupted or truncated RLE data.',
  SIZE_MISMATCH: 'The restored size does not match the archive header.',
  INVALID_BROTLI_FILTER: 'Corrupted preprocessed Brotli data.',
  INVALID_SEGMENTED: 'Corrupted archive segments.',
  TRUNCATED_HEADER: 'The archive header is truncated.',
  INVALID_MAGIC: 'Unknown format. A SARC archive is required.',
  UNSUPPORTED_VERSION: 'The archive version is not supported.',
  UNSUPPORTED_CODEC: 'The archive algorithm is not supported.',
  INVALID_FILENAME: 'Invalid file name length in the archive header.',
  INVALID_UTF8: 'The file name contains invalid UTF-8.',
  INVALID_METHOD: 'Unknown compression method.',
  RANS_UNSUPPORTED_INPUT: 'rANS needs binary integer sequences with recurring differences, up to 8 MiB. Choose Auto for other files.',
  SEGMENTS_UNSUPPORTED_INPUT: 'Segmented mode needs distinct text and binary regions in a file between 64 KiB and 8 MiB. Choose Auto for other files.',
  CM_TOO_LARGE: 'CM supports files up to 16 MiB.',
  INVALID_CM: 'Corrupted CM data.',
  INVALID_BROTLI: 'Corrupted Brotli data or archive size mismatch.',
  INVALID_DEFLATE: 'Corrupted DEFLATE data or archive size mismatch.',
  CHECKSUM_MISMATCH: 'SHA-256 verification failed: the archive is corrupted.',
  INTERNAL_ERROR: 'Internal server error. Try again.',
  NOT_FOUND: 'Route not found.',
};
export function serverError(language: Language, status: number, code?: string, message?: string): string {
  if (language === 'ru' && message) return message;
  if (language === 'en' && code && Object.hasOwn(errors, code)) return errors[code]!;
  return translate(language, 'serverStatus', { status });
}
