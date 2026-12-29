/** Provider-specific codes supplied by an authorized, confirmed dictionary only. */
export interface ReporterSexDictionary {
  readonly male: string;
  readonly female: string;
}

function validCode(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 32
    && value.isWellFormed() && value.trim() === value && !/[\x00-\x1f\x7f]/u.test(value);
}

export function validReporterSexDictionary(dictionary: ReporterSexDictionary | null | undefined): dictionary is ReporterSexDictionary {
  return !!dictionary && validCode(dictionary.male) && validCode(dictionary.female) && dictionary.male !== dictionary.female;
}

export function normalizeReporterSex(value: unknown, dictionary: ReporterSexDictionary | null | undefined): 'MALE' | 'FEMALE' | null {
  if (!validReporterSexDictionary(dictionary) || !validCode(value)) return null;
  return value === dictionary.male ? 'MALE' : value === dictionary.female ? 'FEMALE' : null;
}
