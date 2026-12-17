import test from 'node:test';
import assert from 'node:assert/strict';
import {
  STRATEGIES_PANEL_SECTIONS,
  MODES_PANEL_SECTIONS,
  createDefaultVisibility,
  loadSectionVisibility,
  saveSectionVisibility,
  toggleSectionVisibility,
  setAllSectionsVisibility,
  countVisibleSections,
  StorageAdapter
} from './panelSections';

function createMemoryStorage(initial: Record<string, string> = {}): StorageAdapter {
  const store = new Map<string, string>(Object.entries(initial));
  return {
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    }
  };
}

test('createDefaultVisibility enables every section by default for both panels', () => {
  const stratVis = createDefaultVisibility(STRATEGIES_PANEL_SECTIONS);
  assert.equal(countVisibleSections(stratVis, STRATEGIES_PANEL_SECTIONS), 5);
  assert.equal(stratVis.stats, true);
  assert.equal(stratVis.adaptiveIA, true);
  assert.equal(stratVis.filters, true);
  assert.equal(stratVis.elite, true);
  assert.equal(stratVis.list, true);

  const modesVis = createDefaultVisibility(MODES_PANEL_SECTIONS);
  assert.equal(countVisibleSections(modesVis, MODES_PANEL_SECTIONS), 6);
  assert.equal(modesVis.bankrollParams, true);
  assert.equal(modesVis.collector, true);
  assert.equal(modesVis.byStrategy, true);
  assert.equal(modesVis.evolutionLab, true);
  assert.equal(modesVis.kpis, true);
  assert.equal(modesVis.rankingTable, true);
});

test('toggleSectionVisibility flips only the targeted section without mutating input', () => {
  const initial = createDefaultVisibility(STRATEGIES_PANEL_SECTIONS);
  const afterHide = toggleSectionVisibility(initial, 'adaptiveIA');

  assert.equal(initial.adaptiveIA, true);
  assert.equal(afterHide.adaptiveIA, false);
  assert.equal(afterHide.stats, true);
  assert.equal(countVisibleSections(afterHide, STRATEGIES_PANEL_SECTIONS), 4);

  const afterRestore = toggleSectionVisibility(afterHide, 'adaptiveIA');
  assert.equal(afterRestore.adaptiveIA, true);
  assert.equal(countVisibleSections(afterRestore, STRATEGIES_PANEL_SECTIONS), 5);
});

test('setAllSectionsVisibility shows or hides all sections cleanly', () => {
  const allHidden = setAllSectionsVisibility(MODES_PANEL_SECTIONS, false);
  assert.equal(countVisibleSections(allHidden, MODES_PANEL_SECTIONS), 0);

  const allShown = setAllSectionsVisibility(MODES_PANEL_SECTIONS, true);
  assert.equal(countVisibleSections(allShown, MODES_PANEL_SECTIONS), 6);
});

test('saveSectionVisibility and loadSectionVisibility round-trip cleanly', () => {
  const storage = createMemoryStorage();
  let vis = createDefaultVisibility(MODES_PANEL_SECTIONS);
  vis = toggleSectionVisibility(vis, 'collector');
  vis = toggleSectionVisibility(vis, 'evolutionLab');

  saveSectionVisibility('test_modes_key', vis, storage);
  const loaded = loadSectionVisibility('test_modes_key', MODES_PANEL_SECTIONS, storage);

  assert.deepEqual(loaded, vis);
  assert.equal(loaded.collector, false);
  assert.equal(loaded.evolutionLab, false);
  assert.equal(loaded.bankrollParams, true);
  assert.equal(loaded.rankingTable, true);
});

test('loadSectionVisibility defaults newly added keys to true and ignores unknown keys', () => {
  const storage = createMemoryStorage({
    partial_key: JSON.stringify({ stats: false, obsoleteKey: false, filters: 'invalid' })
  });

  const loaded = loadSectionVisibility('partial_key', STRATEGIES_PANEL_SECTIONS, storage);
  assert.equal(loaded.stats, false);
  assert.equal(loaded.adaptiveIA, true);
  assert.equal(loaded.filters, true);
  assert.equal(loaded.elite, true);
  assert.equal(loaded.list, true);
  assert.equal('obsoleteKey' in loaded, false);
});

test('loadSectionVisibility falls back to all visible on corrupted JSON or storage errors', () => {
  const badJsonStorage = createMemoryStorage({ broken: '{not-valid-json' });
  const loadedBad = loadSectionVisibility('broken', STRATEGIES_PANEL_SECTIONS, badJsonStorage);
  assert.equal(countVisibleSections(loadedBad, STRATEGIES_PANEL_SECTIONS), 5);

  const throwingStorage: StorageAdapter = {
    getItem() {
      throw new Error('storage blocked');
    },
    setItem() {
      throw new Error('storage blocked');
    }
  };
  const loadedErr = loadSectionVisibility('any', MODES_PANEL_SECTIONS, throwingStorage);
  assert.equal(countVisibleSections(loadedErr, MODES_PANEL_SECTIONS), 6);
  assert.doesNotThrow(() => saveSectionVisibility('any', loadedErr, throwingStorage));
});
