import { safeStorage } from './safeStorage';

export interface SectionDefinition<K extends string = string> {
  key: K;
  label: string;
}

export type VisibilityMap<K extends string = string> = Record<K, boolean>;

export interface StorageAdapter {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type StrategiesPanelSectionKey =
  | 'stats'
  | 'adaptiveIA'
  | 'filters'
  | 'elite'
  | 'list';

export type ModesPanelSectionKey =
  | 'bankrollParams'
  | 'collector'
  | 'byStrategy'
  | 'evolutionLab'
  | 'kpis'
  | 'rankingTable';

export const STRATEGIES_SECTIONS_STORAGE_KEY = 'baccarat_panel_sections_strategies_v1';
export const MODES_SECTIONS_STORAGE_KEY = 'baccarat_panel_sections_modes_v1';

export const STRATEGIES_PANEL_SECTIONS: readonly SectionDefinition<StrategiesPanelSectionKey>[] = [
  { key: 'stats', label: 'Resumo de Métricas' },
  { key: 'adaptiveIA', label: 'IA Adaptativa Contínua' },
  { key: 'filters', label: 'Filtros & Busca' },
  { key: 'elite', label: 'Estratégias de Elite' },
  { key: 'list', label: 'Listagem de Diretrizes' }
] as const;

export const MODES_PANEL_SECTIONS: readonly SectionDefinition<ModesPanelSectionKey>[] = [
  { key: 'bankrollParams', label: 'Parâmetros da Banca' },
  { key: 'collector', label: 'Coleta da Mesa (20.000)' },
  { key: 'byStrategy', label: 'Melhor Modo por Padrão' },
  { key: 'evolutionLab', label: 'Laboratório IA de Gestão' },
  { key: 'kpis', label: 'Resumo KPI (Top Modos)' },
  { key: 'rankingTable', label: 'Ranking dos 24 Modos' }
] as const;

export function createDefaultVisibility<K extends string>(
  sections: readonly SectionDefinition<K>[]
): VisibilityMap<K> {
  const map = {} as VisibilityMap<K>;
  for (const section of sections) {
    map[section.key] = true;
  }
  return map;
}

export function loadSectionVisibility<K extends string>(
  storageKey: string,
  sections: readonly SectionDefinition<K>[],
  storage: StorageAdapter = safeStorage
): VisibilityMap<K> {
  const defaults = createDefaultVisibility(sections);
  try {
    const raw = storage.getItem(storageKey);
    if (!raw) return defaults;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return defaults;
    }
    const merged = { ...defaults };
    for (const section of sections) {
      if (typeof (parsed as Record<string, unknown>)[section.key] === 'boolean') {
        merged[section.key] = (parsed as Record<string, boolean>)[section.key];
      }
    }
    return merged;
  } catch {
    return defaults;
  }
}

export function saveSectionVisibility<K extends string>(
  storageKey: string,
  visibility: VisibilityMap<K>,
  storage: StorageAdapter = safeStorage
): void {
  try {
    storage.setItem(storageKey, JSON.stringify(visibility));
  } catch {
    // Ignore storage write errors (e.g. private browsing / quota)
  }
}

export function toggleSectionVisibility<M extends Record<string, boolean>>(
  visibility: M,
  key: keyof M
): M {
  return {
    ...visibility,
    [key]: !visibility[key]
  };
}

export function setAllSectionsVisibility<K extends string>(
  sections: readonly SectionDefinition<K>[],
  visible: boolean
): VisibilityMap<K> {
  const map = {} as VisibilityMap<K>;
  for (const section of sections) {
    map[section.key] = visible;
  }
  return map;
}

export function countVisibleSections<K extends string>(
  visibility: VisibilityMap<K>,
  sections: readonly SectionDefinition<K>[]
): number {
  let count = 0;
  for (const section of sections) {
    if (visibility[section.key]) count += 1;
  }
  return count;
}
