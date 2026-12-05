export type BaccaratShortTarget = 'P' | 'B' | 'T';

export const BACCARAT_SYSTEM_STRATEGY_IDS = [
  'system-baccarat-trends',
  'system-baccarat-probability',
  'system-baccarat-historical-base',
  'system-baccarat-delay'
] as const;

export type BaccaratSystemStrategyId = (typeof BACCARAT_SYSTEM_STRATEGY_IDS)[number];

export function isBaccaratSystemStrategyId(id?: string): id is BaccaratSystemStrategyId {
  return Boolean(
    id &&
      (id === 'system-baccarat-trends' ||
        id === 'system-baccarat-probability' ||
        id === 'system-baccarat-historical-base' ||
        id === 'system-baccarat-delay')
  );
}

export function invertBaccaratShortTarget(target: BaccaratShortTarget | null): BaccaratShortTarget | null {
  if (target === 'P') return 'B';
  if (target === 'B') return 'P';
  return target;
}

export function invertBaccaratEntryLabel(entry: string): string {
  const upper = String(entry || '').toUpperCase().trim();
  if (upper === 'PLAYER' || upper === 'P' || upper === 'JOGADOR') return 'BANKER';
  if (upper === 'BANKER' || upper === 'B' || upper === 'BANCA' || upper === 'BANQUEIRO') return 'PLAYER';
  return entry;
}

export function normalizeDelayThreshold(raw?: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return 6;
  return Math.max(3, Math.min(12, Math.round(n)));
}

export function evaluateSystemBaccaratSignalAt(
  strategyId: string,
  invertTarget: boolean,
  delayThreshold: number,
  outcomeStr: string,
  i: number,
  ngramCounts: Map<string, { P: number; B: number; T: number }>,
  pDelay: number,
  bDelay: number,
  recentP: number,
  recentB: number
): BaccaratShortTarget | null {
  let raw: BaccaratShortTarget | null = null;

  if (strategyId === 'system-baccarat-historical-base') {
    for (let k = 4; k >= 2; k--) {
      if (i < k) continue;
      const key = outcomeStr.slice(i - k, i);
      const st = ngramCounts.get(key);
      if (!st) continue;
      const total = st.P + st.B + st.T;
      if (total < 2) continue;
      if (st.P >= st.B && st.P >= st.T && st.P / total >= 0.7) {
        raw = 'P';
        break;
      }
      if (st.B >= st.P && st.B >= st.T && st.B / total >= 0.7) {
        raw = 'B';
        break;
      }
      if (st.T >= st.P && st.T >= st.B && st.T / total >= 0.7) {
        raw = 'T';
        break;
      }
    }
  } else if (strategyId === 'system-baccarat-delay') {
    const safeThresh = normalizeDelayThreshold(delayThreshold);
    if (pDelay >= safeThresh && pDelay >= bDelay) raw = 'P';
    else if (bDelay >= safeThresh && bDelay > pDelay) raw = 'B';
  } else if (strategyId === 'system-baccarat-trends') {
    if (i >= 6) {
      if (recentP >= recentB + 4) raw = 'P';
      else if (recentB >= recentP + 4) raw = 'B';
    }
  } else if (strategyId === 'system-baccarat-probability') {
    if (i >= 6) {
      if (recentP >= recentB + 3) raw = 'B';
      else if (recentB >= recentP + 3) raw = 'P';
    }
  }

  if (!raw) return null;
  return invertTarget ? invertBaccaratShortTarget(raw) : raw;
}

export function formatSystemAdaptiveModeLabel(
  strategyId: string,
  invertTarget: boolean,
  delayThreshold?: number
): string {
  if (strategyId === 'system-baccarat-delay') {
    const thresh = normalizeDelayThreshold(delayThreshold);
    return invertTarget
      ? `Contra-Atraso (≥${thresh}R · Invertido)`
      : `Atraso Padrão (≥${thresh}R)`;
  }
  if (strategyId === 'system-baccarat-trends') {
    return invertTarget ? 'Contra-Tendência (Invertido)' : 'Seguir Tendência (Padrão)';
  }
  if (strategyId === 'system-baccarat-probability') {
    return invertTarget ? 'Pressão Dominante (Invertido)' : 'Reversão Probabilística (Padrão)';
  }
  return invertTarget ? 'Base Histórica (Contra-Padrão)' : 'Base Histórica (Padrão)';
}
