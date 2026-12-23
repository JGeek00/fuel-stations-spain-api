import type {
  IMunicipalityCentroidsRepository,
  MunicipalityCentroid,
} from '@/application/ports/repositories';

/**
 * In-memory IGN municipality centroids — owns the Map and its readiness flag.
 * Readiness is true only after a complete valid load in this process; an
 * empty replaceAll (failed/empty upstream payload) never becomes ready.
 */
/** Articles that Minetur and IGN place differently (leading, trailing after
 *  a comma, or parenthesised at the end): "Acebeda (La)" vs "La Acebeda",
 *  "Es Mercadal" vs "Mercadal (Es)", "Pinar de El Hierro, El" vs
 *  "El Pinar de El Hierro". Spanish, Catalan and Galician forms. */
const ARTICLES = new Set([
  'el', 'la', 'los', 'las', 'lo', 'l', 'les', 'els', 'es', 'sa', 'ses', 'o', 'a', 'os', 'as',
]);

function tokensOf(text: string): string[] {
  return text
    .replace(/['’]/g, ' ')
    .replace(/[-,/]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/**
 * Equivalent name forms for a municipality name, most specific first.
 * Rank 0 keeps articles (parenthesised ones moved to the front, so
 * "Acebeda (La)" -> "la acebeda"); rank 1 strips leading/trailing
 * articles; rank 2 is rank 1 compacted ("vall d ebo" and "vall de ebo"
 * both -> "valldebo"). The full name (separators -> spaces) comes before
 * each bilingual slash part on its own ("Alicante/Alacant", "Labastida" vs
 * IGN "Labastida/Bastida", "Donostia-San Sebastián" vs
 * "Donostia/San Sebastián"). Diacritic-insensitive throughout.
 * Matching tries forms in order, so an exact name always wins over a
 * stripped/compacted alias of a different municipality.
 */
export function municipalityNameForms(value: unknown): Array<{ rank: number; form: string }> {
  const base = String(value ?? '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase();
  const variants = [base, ...base.split('/').map((part) => part.trim()).filter(Boolean)];
  const ranks: string[][] = [[], [], []];
  for (const variant of variants) {
    const parenthesised: string[] = [];
    const main = variant.replace(/\(([^)]*)\)/g, (_match, inner: string) => {
      parenthesised.push(...tokensOf(inner));
      return ' ';
    });
    const tokens = [...parenthesised, ...tokensOf(main)];
    if (tokens.length === 0) continue;
    ranks[0].push(tokens.join(' '));
    const stripped = [...tokens];
    while (stripped.length > 1 && ARTICLES.has(stripped[0])) stripped.shift();
    while (stripped.length > 1 && ARTICLES.has(stripped[stripped.length - 1])) stripped.pop();
    ranks[1].push(stripped.join(' '));
    // Compact form also equates Spanish "de" with the Catalan elided
    // "d'" ("Vall de Ebo" vs "la Vall d'Ebo" -> "valldebo").
    ranks[2].push(stripped.map((token) => (token === 'de' ? 'd' : token)).join(''));
  }
  const forms: Array<{ rank: number; form: string }> = [];
  ranks.forEach((rankForms, rank) => {
    for (const form of rankForms) {
      if (form && !forms.some((entry) => entry.rank === rank && entry.form === form)) {
        forms.push({ rank, form });
      }
    }
  });
  return forms;
}

function provincePrefix(provinceId: unknown): string {
  const raw = String(provinceId ?? '').trim();
  return /^\d+$/.test(raw) ? parseInt(raw, 10).toString().padStart(2, '0') : raw;
}

class MunicipalityCentroidsRepositoryImpl implements IMunicipalityCentroidsRepository {
  private centroids = new Map<number, MunicipalityCentroid>();
  // `${codinePrefix}|${rank}|${nameForm}` -> centroid. Minetur ids are
  // sequential (not codines), so usecases resolve via province+name here.
  // Rank separates exact names from stripped/compacted aliases, and a key
  // claimed by two different codines at the same rank is dropped as
  // ambiguous rather than resolved to the wrong municipality.
  private byProvinceAndName = new Map<string, MunicipalityCentroid>();
  private ready = false;

  replaceAll(centroids: Map<number, MunicipalityCentroid>): void {
    // Defense in depth at the port boundary: rows with non-finite
    // coordinates are dropped, and readiness requires >=1 valid row left.
    const valid = new Map<number, MunicipalityCentroid>();
    const byName = new Map<string, MunicipalityCentroid>();
    const ambiguous = new Set<string>();
    for (const [codine, centroid] of centroids) {
      if (centroid && Number.isFinite(centroid.latitude) && Number.isFinite(centroid.longitude)) {
        const stored = { ...centroid, codine: centroid.codine ?? codine };
        valid.set(codine, stored);
        const prefix = String(codine).padStart(5, '0').slice(0, 2);
        for (const { rank, form } of municipalityNameForms(stored.nombre)) {
          const key = `${prefix}|${rank}|${form}`;
          const existing = byName.get(key);
          if (existing && existing.codine !== stored.codine) {
            byName.delete(key);
            ambiguous.add(key);
          } else if (!ambiguous.has(key)) {
            byName.set(key, stored);
          }
        }
      }
    }
    this.centroids = valid;
    this.byProvinceAndName = byName;
    this.ready = this.centroids.size > 0;
  }

  get(codine: number): MunicipalityCentroid | undefined {
    return this.centroids.get(codine);
  }

  getByProvinceAndName(provinceId: unknown, name: unknown): MunicipalityCentroid | undefined {
    const prefix = provincePrefix(provinceId);
    for (const { rank, form } of municipalityNameForms(name)) {
      const centroid = this.byProvinceAndName.get(`${prefix}|${rank}|${form}`);
      if (centroid) return centroid;
    }
    return undefined;
  }

  has(codine: number): boolean {
    return this.centroids.has(codine);
  }

  size(): number {
    return this.centroids.size;
  }

  isReady(): boolean {
    return this.ready;
  }

  clear(): void {
    this.centroids.clear();
    this.byProvinceAndName.clear();
    this.ready = false;
  }

  codines(): number[] {
    return [...this.centroids.keys()];
  }
}

export const municipalityCentroidsRepository = new MunicipalityCentroidsRepositoryImpl();
export default municipalityCentroidsRepository;
