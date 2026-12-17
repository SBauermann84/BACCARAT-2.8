import assert from 'node:assert/strict';
import test from 'node:test';
import { GameResult, GameType, ManagementConfig, ManagementMode, RiskProfile } from '../types';
import {
  calculateCumulativeGaleLoss,
  calculateMaxLevelsForBankrollShare,
  MAX_MANAGEMENT_LEVELS
} from './progressionEngine';

function ensureInMemoryLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const mockStorage: Storage = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.has(key) ? store.get(key)! : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, String(value));
    }
  };
  (globalThis as any).localStorage = mockStorage;
  return store;
}

const makeConfig = (mode: ManagementMode, overrides: Partial<ManagementConfig> = {}): ManagementConfig => ({
  mode,
  profile: RiskProfile.MODERATE,
  initialBet: 1,
  minChip: 1,
  minBet: 1,
  maxBet: 999999,
  levels: 10,
  gameTarget: GameType.BACCARAT,
  initialBalance: 1000,
  ...overrides
});

const makeRound = (
  id: string,
  timestamp: number,
  isWin: boolean | undefined,
  profit: number,
  betSize: number = 1,
  result: 'P' | 'B' | 'T' = isWin === undefined ? 'T' : (isWin ? 'P' : 'B')
): GameResult => ({
  id,
  sessionId: 'test-sess',
  gameType: GameType.BACCARAT,
  result,
  timestamp,
  metadata: {},
  isWin,
  profit,
  betSize,
  positionCount: 1
});

test('calculateMaxLevelsForBankrollShare caps Stop Loss at <= 50% of current bankroll across all 18 modes', () => {
  const balance = 1000;
  const maxAllowed = balance * 0.5;

  for (const mode of Object.values(ManagementMode)) {
    const cfg = makeConfig(mode, { minChip: 1, initialBet: 1 });
    const computedLevel = calculateMaxLevelsForBankrollShare(cfg, balance, 0.5, 1);

    assert.ok(computedLevel >= 0 && computedLevel <= MAX_MANAGEMENT_LEVELS, `Out of range for ${mode}: ${computedLevel}`);

    const lossAtComputed = calculateCumulativeGaleLoss({ ...cfg, levels: computedLevel }, balance, 1);
    assert.ok(
      lossAtComputed <= maxAllowed + 1e-6,
      `Expected Stop Loss <= ${maxAllowed} for ${mode} at level ${computedLevel}, got ${lossAtComputed}`
    );

    if (computedLevel < MAX_MANAGEMENT_LEVELS) {
      const lossNext = calculateCumulativeGaleLoss({ ...cfg, levels: computedLevel + 1 }, balance, 1);
      assert.ok(
        lossNext > maxAllowed + 1e-6,
        `Expected level ${computedLevel + 1} for ${mode} to exceed ${maxAllowed}, got ${lossNext}`
      );
    }
  }

  // Exact known thresholds on R$ 1.000 bankroll (50% = R$ 500) with R$ 1 chip
  assert.equal(calculateMaxLevelsForBankrollShare(makeConfig(ManagementMode.MARTINGALE), 1000, 0.5, 1), 7);
  assert.equal(calculateMaxLevelsForBankrollShare(makeConfig(ManagementMode.FIBONACCI), 1000, 0.5, 1), 11);
  assert.equal(calculateMaxLevelsForBankrollShare(makeConfig(ManagementMode.D_ALEMBERT), 1000, 0.5, 1), 30);

  // Permanent Hybrid Soros respects 50% cap over its active recovery ladder (R$ 200 balance, R$ 10 chip -> <= R$ 100)
  const sorosHybridLvls = calculateMaxLevelsForBankrollShare(makeConfig(ManagementMode.SOROS, { minChip: 10, initialBet: 10 }), 200, 0.5, 1);
  assert.ok(sorosHybridLvls >= 2 && sorosHybridLvls <= 6, `Expected Hybrid Soros recovery levels within 2..6 on R$ 200/10, got ${sorosHybridLvls}`);
  assert.ok(
    calculateCumulativeGaleLoss(makeConfig(ManagementMode.SOROS, { minChip: 10, initialBet: 10, levels: sorosHybridLvls }), 200, 1) <= 100
  );

  // Tiny bankroll where even G0 exceeds 50% falls back cleanly to 0
  assert.equal(calculateMaxLevelsForBankrollShare(makeConfig(ManagementMode.MARTINGALE, { minChip: 5, initialBet: 5 }), 6, 0.5, 1), 0);
});

test('useAppStore.updateBankroll auto-calculates levels <= 50% of current balance on mode switch and preserves manual levels edits', async () => {
  ensureInMemoryLocalStorage();
  const { useAppStore } = await import('../store/useAppStore');

  useAppStore.setState((s) => ({
    ...s,
    isSimulationMode: false,
    bankrollBaccarat: {
      ...s.bankrollBaccarat,
      initialBalance: 1000,
      balance: 1000,
      management: {
        ...s.bankrollBaccarat.management,
        mode: ManagementMode.MARTINGALE,
        minChip: 1,
        initialBet: 1,
        levels: 10
      }
    },
    bankroll: {
      ...s.bankrollBaccarat,
      initialBalance: 1000,
      balance: 1000,
      management: {
        ...s.bankrollBaccarat.management,
        mode: ManagementMode.MARTINGALE,
        minChip: 1,
        initialBet: 1,
        levels: 10
      }
    }
  }));

  // 1. Switch to Fibonacci spreading current management (just like App.tsx QuickManagementBar & Auto 1º IA do)
  const before = useAppStore.getState().bankrollBaccarat;
  useAppStore.getState().updateBankroll({
    management: {
      ...before.management,
      mode: ManagementMode.FIBONACCI
    }
  });
  const afterFib = useAppStore.getState().bankrollBaccarat;
  assert.equal(afterFib.management.mode, ManagementMode.FIBONACCI);
  assert.equal(afterFib.management.levels, 11);
  assert.equal(afterFib.stopLoss, 376);
  assert.ok(afterFib.stopLoss <= 500);

  // 2. Manual adjustment to levels (without changing mode) MUST be preserved
  useAppStore.getState().updateBankroll({
    management: {
      ...afterFib.management,
      levels: 4
    }
  });
  assert.equal(useAppStore.getState().bankrollBaccarat.management.levels, 4);

  // 3. Switch back to Martingale while current balance grew to R$ 1.200 (50% = R$ 600 -> Martingale G8 = 511 <= 600)
  useAppStore.setState((s) => ({
    ...s,
    bankrollBaccarat: { ...s.bankrollBaccarat, balance: 1200 },
    bankroll: { ...s.bankrollBaccarat, balance: 1200 }
  }));
  const liveBeforeMg = useAppStore.getState().bankrollBaccarat;
  useAppStore.getState().updateBankroll({
    management: {
      ...liveBeforeMg.management,
      mode: ManagementMode.MARTINGALE
    }
  });
  const afterMg = useAppStore.getState().bankrollBaccarat;
  assert.equal(afterMg.management.mode, ManagementMode.MARTINGALE);
  assert.equal(afterMg.management.levels, 8);
  assert.equal(afterMg.stopLoss, 511);
  assert.ok(afterMg.stopLoss <= 600);
});

test('useAppStore.resetHistory archives executed Baccarat sessions into dailyHistory and ignores empty or simulation resets', async () => {
  const rawStorage = ensureInMemoryLocalStorage();
  const { useAppStore } = await import('../store/useAppStore');
  const { dailyStatsService } = await import('../services/dailyStatsService');

  useAppStore.setState((s) => ({
    ...s,
    isSimulationMode: false,
    dailyHistory: [],
    activeOperationalDateBaccarat: '2026-12-11',
    historyBaccarat: [
      makeRound('r2', 2000, true, 2, 2, 'P'),
      makeRound('r1', 1000, false, -1, 1, 'B')
    ],
    history: [
      makeRound('r2', 2000, true, 2, 2, 'P'),
      makeRound('r1', 1000, false, -1, 1, 'B')
    ],
    bankrollBaccarat: {
      ...s.bankrollBaccarat,
      initialBalance: 1000,
      balance: 1001,
      profit: 1,
      management: {
        ...s.bankrollBaccarat.management,
        mode: ManagementMode.MARTINGALE,
        levels: 7,
        minChip: 1,
        initialBet: 1
      }
    }
  }));

  // 1. Resetting non-empty session archives it to dailyHistory + localStorage
  useAppStore.getState().resetHistory(GameType.BACCARAT);

  const st1 = useAppStore.getState();
  assert.equal(st1.historyBaccarat.length, 0);
  assert.equal(st1.bankrollBaccarat.balance, 1001);
  assert.equal(st1.bankrollBaccarat.initialBalance, 1001);
  assert.equal(st1.bankrollBaccarat.profit, 0);
  assert.equal(st1.dailyHistory.length, 1);
  assert.equal(st1.dailyHistory[0].initialBalance, 1000);
  assert.equal(st1.dailyHistory[0].finalBalance, 1001);
  assert.equal(st1.dailyHistory[0].netProfit, 1);
  assert.equal(st1.dailyHistory[0].totalOperations, 2);
  assert.equal(st1.dailyHistory[0].winsCount, 1);
  assert.equal(st1.dailyHistory[0].lossesCount, 1);
  assert.equal(st1.dailyHistory[0].operationNumber, 1);
  assert.equal(dailyStatsService.getLocalDailyStatsSync().length, 1);
  assert.ok(rawStorage.has('casino_daily_stats_v1'));

  // 2. Resetting after a losing session (R$ 100.00 -> R$ 92.80) MUST preserve R$ 92.80 (never revert to R$ 100.00)
  useAppStore.setState((s) => ({
    ...s,
    historyBaccarat: [makeRound('r3', 2500, false, -7.2, 1, 'B')],
    history: [makeRound('r3', 2500, false, -7.2, 1, 'B')],
    bankrollBaccarat: {
      ...s.bankrollBaccarat,
      initialBalance: 100,
      balance: 92.8,
      profit: -7.2,
      isCustomStopLoss: false,
      management: {
        ...s.bankrollBaccarat.management,
        mode: ManagementMode.MARTINGALE,
        minChip: 1,
        initialBet: 1,
        levels: 5
      }
    }
  }));
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  const stLoss = useAppStore.getState();
  assert.equal(stLoss.historyBaccarat.length, 0);
  assert.equal(stLoss.bankrollBaccarat.balance, 92.8);
  assert.equal(stLoss.bankrollBaccarat.initialBalance, 92.8);
  assert.equal(stLoss.bankrollBaccarat.profit, 0);
  assert.ok(stLoss.bankrollBaccarat.stopLoss <= 92.8 * 0.5 + 1e-6);
  assert.equal(stLoss.dailyHistory.length, 2);
  assert.equal(stLoss.dailyHistory[0].initialBalance, 100);
  assert.equal(stLoss.dailyHistory[0].finalBalance, 92.8);
  assert.equal(stLoss.dailyHistory[0].netLoss, 7.2);

  // 3. Resetting again while empty must NOT create an empty duplicate record and keeps R$ 92.80
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  assert.equal(useAppStore.getState().dailyHistory.length, 2);
  assert.equal(useAppStore.getState().bankrollBaccarat.balance, 92.8);

  // 4. Resetting in simulation mode must NOT pollute dailyHistory and preserves simulation balance
  useAppStore.setState((s) => ({
    ...s,
    isSimulationMode: true,
    simulationHistoryBaccarat: [makeRound('sim1', 3000, true, 1, 1, 'P')],
    simulationBankrollBaccarat: {
      ...s.simulationBankrollBaccarat,
      initialBalance: 100,
      balance: 92.8,
      profit: -7.2
    }
  }));
  useAppStore.getState().resetHistory(GameType.BACCARAT);
  assert.equal(useAppStore.getState().simulationHistoryBaccarat.length, 0);
  assert.equal(useAppStore.getState().simulationBankrollBaccarat.balance, 92.8);
  assert.equal(useAppStore.getState().dailyHistory.length, 2);
});
