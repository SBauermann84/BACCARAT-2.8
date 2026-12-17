import { GameResult, Strategy, GameType } from '../types';
import { 
  parseBaccaratResult, 
  buildBigRoad, 
  computeDerivedRoadSignals, 
  BaccaratOutcome,
  BigRoadCell
} from '../utils/baccaratRoads';

export type RoadSource = 'big_road' | 'big_eye' | 'small_road' | 'cockroach' | 'confluence' | 'bead_plate';

export interface MinedBaccaratPattern {
  id: string;
  name: string;
  roadSource: RoadSource;
  roadSourceLabel: string;
  description: string;
  predictedEntry: 'PLAYER' | 'BANKER' | 'TIE';
  totalOccurrences: number;
  wins: number;
  losses: number;
  ties: number;
  assertiveness: number; // Win rate percentage 0 - 100
  confidence: number;
  isActive: boolean;
  ruleCode: string;
  triggerCondition: (history: GameResult[]) => 'PLAYER' | 'BANKER' | 'TIE' | null;
}

/**
 * Evaluates history up to index `endIdx` (non-inclusive) and determines if a pattern fires.
 * If fired, returns the recommended entry ('PLAYER' | 'BANKER' | 'TIE').
 */
type PatternEvaluator = (
  subHistory: GameResult[],
  bigRoadCells: BigRoadCell[],
  bigEyeSignals: ('RED' | 'BLUE')[],
  smallRoadSignals: ('RED' | 'BLUE')[],
  cockroachSignals: ('RED' | 'BLUE')[]
) => 'PLAYER' | 'BANKER' | 'TIE' | null;

interface CandidatePatternSpec {
  id: string;
  nameTemplate: string;
  roadSource: RoadSource;
  roadSourceLabel: string;
  description: string;
  needsRoads?: boolean;
  evaluator: PatternEvaluator;
}

const CANDIDATE_BY_ID = new Map<string, CandidatePatternSpec>();

/**
 * Pre-defined candidates covering Big Road, Big Eye Boy, Small Road, Cockroach Road,
 * Multi-Road Confluences, and Bead Plate N-Grams.
 */
const CANDIDATE_PATTERNS: CandidatePatternSpec[] = [
  // 1. GRANDE ESTRADA (BIG ROAD) PATTERNS
  {
    id: 'bigroad_dragon_banker',
    nameTemplate: 'Grande Estrada: Sequência Dragão Banker (Repetição)',
    roadSource: 'big_road',
    roadSourceLabel: 'Grande Estrada',
    description: 'Detecta sequência contínua de Banker (3+ seguidos) na Grande Estrada e projeta continuação do Dragão.',
    evaluator: (subHist) => {
      if (subHist.length < 3) return null;
      const recent = subHist.slice(-3).map(h => parseBaccaratResult(h.result));
      if (recent.every(r => r === 'B')) return 'BANKER';
      return null;
    }
  },
  {
    id: 'bigroad_dragon_player',
    nameTemplate: 'Grande Estrada: Sequência Dragão Player (Repetição)',
    roadSource: 'big_road',
    roadSourceLabel: 'Grande Estrada',
    description: 'Detecta sequência contínua de Player (3+ seguidos) na Grande Estrada e projeta continuação do Dragão.',
    evaluator: (subHist) => {
      if (subHist.length < 3) return null;
      const recent = subHist.slice(-3).map(h => parseBaccaratResult(h.result));
      if (recent.every(r => r === 'P')) return 'PLAYER';
      return null;
    }
  },
  {
    id: 'bigroad_ping_pong',
    nameTemplate: 'Grande Estrada: Alternância Ping-Pong (P-B-P-B)',
    roadSource: 'big_road',
    roadSourceLabel: 'Grande Estrada',
    description: 'Identifica ciclos de alternância perfeita entre Player e Banker e projeta a inversão na próxima mão.',
    evaluator: (subHist) => {
      if (subHist.length < 4) return null;
      const r = subHist.slice(-4).map(h => parseBaccaratResult(h.result)).filter(x => x !== 'T');
      if (r.length < 4) return null;
      if (r[0] === 'P' && r[1] === 'B' && r[2] === 'P' && r[3] === 'B') return 'PLAYER';
      if (r[0] === 'B' && r[1] === 'P' && r[2] === 'B' && r[3] === 'P') return 'BANKER';
      return null;
    }
  },
  {
    id: 'bigroad_double_cut',
    nameTemplate: 'Grande Estrada: Padrão Duplo Corte (P-P-B-B)',
    roadSource: 'big_road',
    roadSourceLabel: 'Grande Estrada',
    description: 'Identifica colunas de altura 2 seguidas (Duplo Corte) e projeta o fechamento do segundo par.',
    evaluator: (subHist) => {
      if (subHist.length < 4) return null;
      const r = subHist.slice(-4).map(h => parseBaccaratResult(h.result)).filter(x => x !== 'T');
      if (r.length < 4) return null;
      if (r[0] === 'P' && r[1] === 'P' && r[2] === 'B' && r[3] === 'B') return 'PLAYER';
      if (r[0] === 'B' && r[1] === 'B' && r[2] === 'P' && r[3] === 'P') return 'BANKER';
      return null;
    }
  },

  // 2. OLHO GRANDE (BIG EYE BOY) PATTERNS
  {
    id: 'bigeye_red_dominance',
    nameTemplate: 'Olho Grande: Domínio de Círculos Vermelhos (Simetria)',
    roadSource: 'big_eye',
    roadSourceLabel: 'Olho Grande',
    description: 'Quando o Olho Grande gera 2 ou mais círculos vermelhos seguidos, indica estabilidade do padrão.',
    needsRoads: true,
    evaluator: (subHist, _br, bigEye) => {
      if (bigEye.length < 2) return null;
      const lastTwo = bigEye.slice(-2);
      if (lastTwo.every(s => s === 'RED')) {
        const lastRes = parseBaccaratResult(subHist[subHist.length - 1]?.result);
        return lastRes === 'B' ? 'BANKER' : 'PLAYER';
      }
      return null;
    }
  },
  {
    id: 'bigeye_blue_break',
    nameTemplate: 'Olho Grande: Círculos Azuis de Ruptura (Corte de Tendência)',
    roadSource: 'big_eye',
    roadSourceLabel: 'Olho Grande',
    description: 'Identifica acúmulo de círculos azuis no Olho Grande projetando a quebra de padrão atual.',
    needsRoads: true,
    evaluator: (subHist, _br, bigEye) => {
      if (bigEye.length < 2) return null;
      const lastTwo = bigEye.slice(-2);
      if (lastTwo.every(s => s === 'BLUE')) {
        const lastRes = parseBaccaratResult(subHist[subHist.length - 1]?.result);
        return lastRes === 'B' ? 'PLAYER' : 'BANKER'; // Invert
      }
      return null;
    }
  },

  // 3. PEQUENO CAMINHO (SMALL ROAD) PATTERNS
  {
    id: 'smallroad_red_symmetry',
    nameTemplate: 'Pequeno Caminho: Pontos Vermelhos de Consistência',
    roadSource: 'small_road',
    roadSourceLabel: 'Pequeno Caminho',
    description: 'Analisa o Pequeno Caminho (Gap 2) para detectar repetição do comportamento de colunas anteriores.',
    needsRoads: true,
    evaluator: (subHist, _br, _be, smallRoad) => {
      if (smallRoad.length < 2) return null;
      const lastTwo = smallRoad.slice(-2);
      if (lastTwo.every(s => s === 'RED')) {
        const lastRes = parseBaccaratResult(subHist[subHist.length - 1]?.result);
        return lastRes === 'B' ? 'BANKER' : 'PLAYER';
      }
      return null;
    }
  },

  // 4. COCKROACH ROAD PATTERNS
  {
    id: 'cockroach_red_bar',
    nameTemplate: 'Cockroach Road: Sequência de Barras Vermelhas',
    roadSource: 'cockroach',
    roadSourceLabel: 'Cockroach Road',
    description: 'Analisa a Cockroach Road (Gap 3) quando atinge padrão de simetria pelas barras inclinadas vermelhas.',
    needsRoads: true,
    evaluator: (subHist, _br, _be, _sm, cockroach) => {
      if (cockroach.length < 2) return null;
      const lastTwo = cockroach.slice(-2);
      if (lastTwo.every(s => s === 'RED')) {
        const lastRes = parseBaccaratResult(subHist[subHist.length - 1]?.result);
        return lastRes === 'B' ? 'BANKER' : 'PLAYER';
      }
      return null;
    }
  },

  // 5. CONFLUÊNCIAS MULTI-ESTRADAS (TRI-ROAD & BI-ROAD CONFLUENCES)
  {
    id: 'confluence_triple_red',
    nameTemplate: 'Confluência Máxima: Tríplice Vermelho (Olho Grande + Pequeno + Cockroach)',
    roadSource: 'confluence',
    roadSourceLabel: 'Confluência Máxima',
    description: 'Sinal de altíssima probabilidade: Olho Grande, Pequeno Caminho e Cockroach Road confirmam Vermelho juntas!',
    needsRoads: true,
    evaluator: (subHist, _br, bigEye, smallRoad, cockroach) => {
      if (bigEye.length < 1 || smallRoad.length < 1 || cockroach.length < 1) return null;
      const lastBE = bigEye[bigEye.length - 1];
      const lastSR = smallRoad[smallRoad.length - 1];
      const lastCR = cockroach[cockroach.length - 1];

      if (lastBE === 'RED' && lastSR === 'RED' && lastCR === 'RED') {
        const lastRes = parseBaccaratResult(subHist[subHist.length - 1]?.result);
        return lastRes === 'B' ? 'BANKER' : 'PLAYER';
      }
      return null;
    },
  },
  {
    id: 'confluence_double_red_bigroad',
    nameTemplate: 'Confluência Mestre: Grande Estrada + Olho Grande (Simetria Dupla)',
    roadSource: 'confluence',
    roadSourceLabel: 'Confluência Dupla',
    description: 'Valida a tendência de alta da Grande Estrada confirmada simultaneamente pelo Olho Grande em Vermelho.',
    needsRoads: true,
    evaluator: (subHist, _br, bigEye) => {
      if (subHist.length < 2 || bigEye.length < 1) return null;
      const lastRes = parseBaccaratResult(subHist[subHist.length - 1]?.result);
      const prevRes = parseBaccaratResult(subHist[subHist.length - 2]?.result);
      const lastBE = bigEye[bigEye.length - 1];

      if (lastRes === prevRes && lastBE === 'RED') {
        return lastRes === 'B' ? 'BANKER' : 'PLAYER';
      }
      return null;
    }
  },

  // 6. BEAD PLATE N-GRAMS
  {
    id: 'bead_ppb_break',
    nameTemplate: 'Bead Plate: Micro-Padrão P-P-B -> Entrada Banker',
    roadSource: 'bead_plate',
    roadSourceLabel: 'Bead Plate',
    description: 'Micro-sequência do Bead Plate: após dois Players seguidos de um Banker, projeta consolidação de Banker.',
    evaluator: (subHist) => {
      if (subHist.length < 3) return null;
      const r = subHist.slice(-3).map(h => parseBaccaratResult(h.result));
      if (r[0] === 'P' && r[1] === 'P' && r[2] === 'B') return 'BANKER';
      return null;
    }
  },
  {
    id: 'bead_bbp_break',
    nameTemplate: 'Bead Plate: Micro-Padrão B-B-P -> Entrada Player',
    roadSource: 'bead_plate',
    roadSourceLabel: 'Bead Plate',
    description: 'Micro-sequência do Bead Plate: após dois Bankers seguidos de um Player, projeta consolidação de Player.',
    evaluator: (subHist) => {
      if (subHist.length < 3) return null;
      const r = subHist.slice(-3).map(h => parseBaccaratResult(h.result));
      if (r[0] === 'B' && r[1] === 'B' && r[2] === 'P') return 'PLAYER';
      return null;
    }
  },
  // 7. ADVANCED MARKOV CHAIN PREDICTOR (2nd-Order State Transitions)
  {
    id: 'baccarat_markov_chain_predictor',
    nameTemplate: 'Cadeia de Markov de 2ª Ordem (Transição Estatística)',
    roadSource: 'bead_plate',
    roadSourceLabel: 'Transições',
    description: 'Calcula a probabilidade de transição de estados de 2 rodadas (ex: P-P, B-B) para o próximo resultado baseado no histórico recente e prevê a transição dominante (>65% confluência).',
    evaluator: (subHist) => {
      if (subHist.length < 15) return null;
      // Use recent sliding window of up to 60 elements to build the transitions matrix
      const windowData = subHist.slice(-60).map(h => parseBaccaratResult(h.result)).filter(x => x === 'P' || x === 'B');
      if (windowData.length < 5) return null;

      // Identify last state of 2 rounds (e.g. PP, PB, BP, BB)
      const lastState = windowData.slice(-2).join('-');
      if (lastState.length < 3) return null;

      // Map transitions
      const transitionsCount: Record<string, { P: number; B: number }> = {};
      for (let i = 0; i < windowData.length - 2; i++) {
        const state = `${windowData[i]}-${windowData[i+1]}`;
        const next = windowData[i+2];
        if (next === 'P' || next === 'B') {
          if (!transitionsCount[state]) transitionsCount[state] = { P: 0, B: 0 };
          transitionsCount[state][next]++;
        }
      }

      const stats = transitionsCount[lastState];
      if (stats) {
        const total = stats.P + stats.B;
        if (total >= 3) {
          const pProb = stats.P / total;
          const bProb = stats.B / total;
          if (pProb >= 0.65) return 'PLAYER';
          if (bProb >= 0.65) return 'BANKER';
        }
      }
      return null;
    }
  },
  // 8. ANTI-DRAGON / REVERSÃO DE SEQUÊNCIA LONGA (4+ SEGUIDOS)
  {
    id: 'bigroad_dragon_break_banker',
    nameTemplate: 'Grande Estrada: Quebra de Dragão Banker (4+ → Corte Player)',
    roadSource: 'big_road',
    roadSourceLabel: 'Grande Estrada',
    description: 'Detecta exaustão de Dragão Banker (4 ou mais Bankers consecutivos) em sapatilhas de corte e projeta reversão para Player.',
    evaluator: (subHist) => {
      if (subHist.length < 4) return null;
      const recent = subHist.slice(-4).map(h => parseBaccaratResult(h.result));
      if (recent.every(r => r === 'B')) return 'PLAYER';
      return null;
    }
  },
  {
    id: 'bigroad_dragon_break_player',
    nameTemplate: 'Grande Estrada: Quebra de Dragão Player (4+ → Corte Banker)',
    roadSource: 'big_road',
    roadSourceLabel: 'Grande Estrada',
    description: 'Detecta exaustão de Dragão Player (4 ou mais Players consecutivos) em sapatilhas de corte e projeta reversão para Banker.',
    evaluator: (subHist) => {
      if (subHist.length < 4) return null;
      const recent = subHist.slice(-4).map(h => parseBaccaratResult(h.result));
      if (recent.every(r => r === 'P')) return 'BANKER';
      return null;
    }
  },
  // 9. ESTRADAS DERIVADAS AZUIS (RUPTURA / MESA PICOTADA)
  {
    id: 'smallroad_blue_break',
    nameTemplate: 'Pequeno Caminho: Pontos Azuis de Ruptura (Inversão)',
    roadSource: 'small_road',
    roadSourceLabel: 'Pequeno Caminho',
    description: 'Detecta 2 ou mais pontos azuis seguidos no Pequeno Caminho (Gap 2), projetando quebra do último lado vencedor.',
    needsRoads: true,
    evaluator: (subHist, _br, _be, smallRoad) => {
      if (smallRoad.length < 2) return null;
      const lastTwo = smallRoad.slice(-2);
      if (lastTwo.every(s => s === 'BLUE')) {
        for (let k = subHist.length - 1; k >= 0; k--) {
          const r = parseBaccaratResult(subHist[k]?.result);
          if (r === 'B') return 'PLAYER';
          if (r === 'P') return 'BANKER';
        }
      }
      return null;
    }
  },
  {
    id: 'cockroach_blue_bar',
    nameTemplate: 'Cockroach Road: Barras Azuis de Ruptura (Inversão)',
    roadSource: 'cockroach',
    roadSourceLabel: 'Cockroach Road',
    description: 'Detecta 2 ou mais barras azuis seguidas na Cockroach Road (Gap 3), projetando quebra imediata de sequência.',
    needsRoads: true,
    evaluator: (subHist, _br, _be, _sm, cockroach) => {
      if (cockroach.length < 2) return null;
      const lastTwo = cockroach.slice(-2);
      if (lastTwo.every(s => s === 'BLUE')) {
        for (let k = subHist.length - 1; k >= 0; k--) {
          const r = parseBaccaratResult(subHist[k]?.result);
          if (r === 'B') return 'PLAYER';
          if (r === 'P') return 'BANKER';
        }
      }
      return null;
    }
  },
  // 10. CONFLUÊNCIAS MULTI-ESTRADAS AVANÇADAS (TRÍPLICE AZUL + MAIORIA 2-DE-3)
  {
    id: 'confluence_triple_blue',
    nameTemplate: 'Confluência Máxima: Tríplice Azul (Olho Grande + Pequeno + Cockroach)',
    roadSource: 'confluence',
    roadSourceLabel: 'Confluência Máxima',
    description: 'As três estradas derivadas confirmam Azul simultaneamente, indicando quebra forte de padrão e inversão.',
    needsRoads: true,
    evaluator: (subHist, _br, bigEye, smallRoad, cockroach) => {
      if (bigEye.length < 1 || smallRoad.length < 1 || cockroach.length < 1) return null;
      if (
        bigEye[bigEye.length - 1] === 'BLUE' &&
        smallRoad[smallRoad.length - 1] === 'BLUE' &&
        cockroach[cockroach.length - 1] === 'BLUE'
      ) {
        for (let k = subHist.length - 1; k >= 0; k--) {
          const r = parseBaccaratResult(subHist[k]?.result);
          if (r === 'B') return 'PLAYER';
          if (r === 'P') return 'BANKER';
        }
      }
      return null;
    }
  },
  {
    id: 'confluence_majority_red',
    nameTemplate: 'Confluência 2-de-3: Maioria Vermelha nas Estradas Derivadas',
    roadSource: 'confluence',
    roadSourceLabel: 'Confluência 2-de-3',
    description: 'Quando ao menos 2 das 3 estradas derivadas (Olho Grande, Pequeno, Cockroach) confirmam Vermelho, acompanha a tendência ativa.',
    needsRoads: true,
    evaluator: (subHist, _br, bigEye, smallRoad, cockroach) => {
      if (bigEye.length < 1 || smallRoad.length < 1 || cockroach.length < 1) return null;
      const reds =
        (bigEye[bigEye.length - 1] === 'RED' ? 1 : 0) +
        (smallRoad[smallRoad.length - 1] === 'RED' ? 1 : 0) +
        (cockroach[cockroach.length - 1] === 'RED' ? 1 : 0);
      if (reds >= 2) {
        for (let k = subHist.length - 1; k >= 0; k--) {
          const r = parseBaccaratResult(subHist[k]?.result);
          if (r === 'B') return 'BANKER';
          if (r === 'P') return 'PLAYER';
        }
      }
      return null;
    }
  },
  {
    id: 'confluence_majority_blue',
    nameTemplate: 'Confluência 2-de-3: Maioria Azul nas Estradas Derivadas',
    roadSource: 'confluence',
    roadSourceLabel: 'Confluência 2-de-3',
    description: 'Quando ao menos 2 das 3 estradas derivadas confirmam Azul, indica regime de quebra/alternância e projeta inversão.',
    needsRoads: true,
    evaluator: (subHist, _br, bigEye, smallRoad, cockroach) => {
      if (bigEye.length < 1 || smallRoad.length < 1 || cockroach.length < 1) return null;
      const blues =
        (bigEye[bigEye.length - 1] === 'BLUE' ? 1 : 0) +
        (smallRoad[smallRoad.length - 1] === 'BLUE' ? 1 : 0) +
        (cockroach[cockroach.length - 1] === 'BLUE' ? 1 : 0);
      if (blues >= 2) {
        for (let k = subHist.length - 1; k >= 0; k--) {
          const r = parseBaccaratResult(subHist[k]?.result);
          if (r === 'B') return 'PLAYER';
          if (r === 'P') return 'BANKER';
        }
      }
      return null;
    }
  },
  // 11. PADRÃO ESPELHO 1-2-1 E RETOMADA PÓS-EMPATE (TIE)
  {
    id: 'bigroad_mirror_121',
    nameTemplate: 'Grande Estrada: Padrão Espelho 1-2-1 (P-B-B-P / B-P-P-B)',
    roadSource: 'big_road',
    roadSourceLabel: 'Grande Estrada',
    description: 'Identifica simetria em espelho 1-2-1 (ex: P-B-B-P) e projeta a continuação/fechamento do espelho no lado dominante.',
    evaluator: (subHist) => {
      if (subHist.length < 4) return null;
      const r = subHist.slice(-4).map(h => parseBaccaratResult(h.result));
      if (r.some(x => x === 'T')) return null;
      if (r[0] === 'P' && r[1] === 'B' && r[2] === 'B' && r[3] === 'P') return 'PLAYER';
      if (r[0] === 'B' && r[1] === 'P' && r[2] === 'P' && r[3] === 'B') return 'BANKER';
      return null;
    }
  },
  {
    id: 'bead_post_tie_momentum',
    nameTemplate: 'Bead Plate: Retomada Pós-Empate (Tie mantém tendência)',
    roadSource: 'bead_plate',
    roadSourceLabel: 'Bead Plate',
    description: 'Após ocorrência de Empate (Tie), projeta a retomada imediata do lado vencedor imediatamente anterior ao empate.',
    evaluator: (subHist) => {
      if (subHist.length < 2) return null;
      const last = parseBaccaratResult(subHist[subHist.length - 1]?.result);
      const prev = parseBaccaratResult(subHist[subHist.length - 2]?.result);
      if (last === 'T') {
        if (prev === 'B') return 'BANKER';
        if (prev === 'P') return 'PLAYER';
      }
      return null;
    }
  }
];

for (const c of CANDIDATE_PATTERNS) {
  CANDIDATE_BY_ID.set(c.id, c);
}

export interface BaccaratRoadSnapshot {
  bigRoadCells: BigRoadCell[];
  bigEyeSignals: ('RED' | 'BLUE')[];
  smallRoadSignals: ('RED' | 'BLUE')[];
  cockroachSignals: ('RED' | 'BLUE')[];
}

export function minedPatternNeedsRoads(minedId: string): boolean {
  return Boolean(CANDIDATE_BY_ID.get(minedId)?.needsRoads);
}

export function buildBaccaratRoadSnapshot(chronoSubHistory: GameResult[]): BaccaratRoadSnapshot {
  const { cells: bigRoadCells, occupied } = buildBigRoad(chronoSubHistory);
  return {
    bigRoadCells,
    bigEyeSignals: computeDerivedRoadSignals(bigRoadCells, occupied, 1),
    smallRoadSignals: computeDerivedRoadSignals(bigRoadCells, occupied, 2),
    cockroachSignals: computeDerivedRoadSignals(bigRoadCells, occupied, 3)
  };
}

export function createIncrementalBaccaratRoadTracker(expectedLength: number = 300): {
  advance: (outcome: BaccaratOutcome) => void;
  snapshot: BaccaratRoadSnapshot;
} {
  const rows = 6;
  const maxColsLimit = Math.max(120, expectedLength + 20);
  const occupied: boolean[][] = Array.from({ length: Math.max(rows + 2, 12) }, () => Array(maxColsLimit).fill(false));
  const bigRoadCells: BigRoadCell[] = [];
  const bigEyeSignals: ('RED' | 'BLUE')[] = [];
  const smallRoadSignals: ('RED' | 'BLUE')[] = [];
  const cockroachSignals: ('RED' | 'BLUE')[] = [];

  let lastWinner: 'P' | 'B' | null = null;
  let currentColumnStart = 0;
  let row = 0;
  let col = 0;
  let pendingTiesAtStart = 0;

  const getColHeight = (colIndex: number): number => {
    if (colIndex < 0) return 0;
    let height = 0;
    const maxRows = Math.min(50, occupied.length);
    for (let r = 0; r < maxRows; r++) {
      if (occupied[r]?.[colIndex]) height++;
      else break;
    }
    return height;
  };

  const pushDerivedForCell = (r: number, c: number, gap: number, targetSignals: ('RED' | 'BLUE')[]) => {
    if (!((c === gap && r >= 1) || c > gap)) return;
    if (r === 0) {
      const h1 = getColHeight(c - 1);
      const h2 = getColHeight(c - 1 - gap);
      targetSignals.push(h1 === h2 ? 'RED' : 'BLUE');
    } else {
      const targetCol = c - gap;
      const hasCellAtSameRow = targetCol >= 0 && Boolean(occupied[r]?.[targetCol]);
      if (hasCellAtSameRow) {
        targetSignals.push('RED');
      } else {
        const hasCellAtRowAbove = targetCol >= 0 && r > 0 && Boolean(occupied[r - 1]?.[targetCol]);
        targetSignals.push(hasCellAtRowAbove ? 'BLUE' : 'RED');
      }
    }
  };

  const advance = (outcome: BaccaratOutcome) => {
    if (outcome === 'T') {
      if (bigRoadCells.length > 0) {
        bigRoadCells[bigRoadCells.length - 1].tieCount += 1;
      } else {
        pendingTiesAtStart += 1;
      }
      return;
    }

    if (lastWinner === null) {
      lastWinner = outcome;
      row = 0;
      col = 0;
      currentColumnStart = 0;
    } else if (outcome === lastWinner) {
      if (row + 1 < rows && !occupied[row + 1]?.[col]) {
        row++;
      } else {
        col++;
      }
    } else {
      lastWinner = outcome;
      currentColumnStart = currentColumnStart + 1;
      col = currentColumnStart;
      while (occupied[0]?.[col]) {
        col++;
      }
      currentColumnStart = col;
      row = 0;
    }

    if (occupied[row]) {
      occupied[row][col] = true;
    }

    bigRoadCells.push({
      winner: outcome,
      tieCount: pendingTiesAtStart,
      row,
      col
    });
    pendingTiesAtStart = 0;

    pushDerivedForCell(row, col, 1, bigEyeSignals);
    pushDerivedForCell(row, col, 2, smallRoadSignals);
    pushDerivedForCell(row, col, 3, cockroachSignals);
  };

  return {
    advance,
    snapshot: {
      bigRoadCells,
      bigEyeSignals,
      smallRoadSignals,
      cockroachSignals
    }
  };
}

/**
 * Evaluates a mined pattern using a precomputed chronological slice and optional precomputed road snapshot.
 * Ideal for high-speed loops (e.g., 20,000-round backtests) without repeating Big Road builds.
 */
export function evaluateMinedPatternWithRoads(
  minedId: string,
  chronoSubHistory: GameResult[],
  roadSnapshot?: BaccaratRoadSnapshot
): 'PLAYER' | 'BANKER' | 'TIE' | null {
  const candidate = CANDIDATE_BY_ID.get(minedId);
  if (!candidate || chronoSubHistory.length < 3) return null;

  if (!candidate.needsRoads) {
    return candidate.evaluator(chronoSubHistory, [], [], [], []);
  }

  const snap = roadSnapshot || buildBaccaratRoadSnapshot(chronoSubHistory);
  return candidate.evaluator(
    chronoSubHistory,
    snap.bigRoadCells,
    snap.bigEyeSignals,
    snap.smallRoadSignals,
    snap.cockroachSignals
  );
}

/**
 * Evaluates whether a specific mined pattern ID triggers on the current history state (newest-first).
 */
export function evaluateMinedPatternTrigger(minedId: string, history: GameResult[]): 'PLAYER' | 'BANKER' | 'TIE' | null {
  const candidate = CANDIDATE_BY_ID.get(minedId);
  if (!candidate || !history || history.length < 3) return null;

  // Bounded window (max 60 newest items) keeps evaluation O(1) even on 20,000-round buffers
  const recentLimit = candidate.id === 'baccarat_markov_chain_predictor' ? 60 : (candidate.needsRoads ? 48 : 8);
  const chrono = history.slice(0, recentLimit).reverse();

  if (!candidate.needsRoads) {
    return candidate.evaluator(chrono, [], [], [], []);
  }

  const snap = buildBaccaratRoadSnapshot(chrono);
  return candidate.evaluator(
    chrono,
    snap.bigRoadCells,
    snap.bigEyeSignals,
    snap.smallRoadSignals,
    snap.cockroachSignals
  );
}

/**
 * Provides baseline strategy instances for all candidate patterns before history is populated.
 */
export function getInitialMinedBaccaratStrategies(): Strategy[] {
  return CANDIDATE_PATTERNS.map((candidate, index) => {
    return {
      id: `mined-baccarat-${candidate.id}`,
      name: `${candidate.nameTemplate} (Monitorando)`,
      gameType: GameType.BACCARAT,
      isActive: true,
      isSystem: true,
      isCustom: true,
      createdAt: Date.now() - index * 1000,
      rules: {
        baccaratPattern: [
          { r: 0, c: 0, type: 'B' },
          { r: 0, c: 1, type: '?' }
        ],
        minedId: candidate.id,
        roadSource: candidate.roadSource,
        predictedEntry: 'BANKER'
      },
      performance: {
        totalEntries: 0,
        wins: 0,
        losses: 0,
        winRate: 0,
        roi: 0,
        maxDrawdown: 0
      }
    };
  });
}

/**
 * Mines and backtests patterns against history.
 * Returns ranked mined patterns with full stats and high assertiveness filtering.
 */
export function mineBaccaratPatterns(
  history: GameResult[],
  minWinRate: number = 70,
  options?: { maxWindow?: number; maxEvalRounds?: number }
): MinedBaccaratPattern[] {
  if (!history) return [];

  // If history is less than 3, return candidates with baseline template values
  if (history.length < 3) {
    return CANDIDATE_PATTERNS.map((candidate) => ({
      id: candidate.id,
      name: `${candidate.nameTemplate} (Monitorando)`,
      roadSource: candidate.roadSource,
      roadSourceLabel: candidate.roadSourceLabel,
      description: candidate.description,
      predictedEntry: 'BANKER',
      totalOccurrences: 0,
      wins: 0,
      losses: 0,
      ties: 0,
      assertiveness: 0,
      confidence: 0,
      isActive: true,
      ruleCode: candidate.id,
      triggerCondition: (hist: GameResult[]) => evaluateMinedPatternTrigger(candidate.id, hist)
    }));
  }

  const maxWindow = Math.max(10, options?.maxWindow ?? 300);
  const maxEvaluationRounds = Math.max(10, options?.maxEvalRounds ?? 60);

  // Slice to the newest maxWindow rounds so 20,000-round rolling buffers stay responsive
  const recentWindow = history.slice(0, maxWindow);
  // Chronological order: index 0 is oldest, index N-1 is newest
  const chrono = [...recentWindow].reverse();

  const minStep = Math.min(2, chrono.length - 1);
  const startIdx = Math.max(minStep, chrono.length - maxEvaluationRounds);

  // Maintain incremental Big Road + Derived Roads across steps (100% identical to full rebuilds, ~30x faster)
  const rows = 6;
  const maxColsLimit = Math.max(120, chrono.length + 20);
  const occupied: boolean[][] = Array.from({ length: Math.max(rows + 2, 12) }, () => Array(maxColsLimit).fill(false));
  const bigRoadCells: BigRoadCell[] = [];
  const bigEyeSignals: ('RED' | 'BLUE')[] = [];
  const smallRoadSignals: ('RED' | 'BLUE')[] = [];
  const cockroachSignals: ('RED' | 'BLUE')[] = [];

  let lastWinner: 'P' | 'B' | null = null;
  let currentColumnStart = 0;
  let row = 0;
  let col = 0;
  let pendingTiesAtStart = 0;

  const getColHeight = (colIndex: number): number => {
    if (colIndex < 0) return 0;
    let height = 0;
    const maxRows = Math.min(50, occupied.length);
    for (let r = 0; r < maxRows; r++) {
      if (occupied[r]?.[colIndex]) height++;
      else break;
    }
    return height;
  };

  const pushDerivedForCell = (r: number, c: number, gap: number, targetSignals: ('RED' | 'BLUE')[]) => {
    if (!((c === gap && r >= 1) || c > gap)) return;
    if (r === 0) {
      const h1 = getColHeight(c - 1);
      const h2 = getColHeight(c - 1 - gap);
      targetSignals.push(h1 === h2 ? 'RED' : 'BLUE');
    } else {
      const targetCol = c - gap;
      const hasCellAtSameRow = targetCol >= 0 && Boolean(occupied[r]?.[targetCol]);
      if (hasCellAtSameRow) {
        targetSignals.push('RED');
      } else {
        const hasCellAtRowAbove = targetCol >= 0 && r > 0 && Boolean(occupied[r - 1]?.[targetCol]);
        targetSignals.push(hasCellAtRowAbove ? 'BLUE' : 'RED');
      }
    }
  };

  const advanceRoadWithOutcome = (outcome: BaccaratOutcome) => {
    if (outcome === 'T') {
      if (bigRoadCells.length > 0) {
        bigRoadCells[bigRoadCells.length - 1].tieCount += 1;
      } else {
        pendingTiesAtStart += 1;
      }
      return;
    }

    if (lastWinner === null) {
      lastWinner = outcome;
      row = 0;
      col = 0;
      currentColumnStart = 0;
    } else if (outcome === lastWinner) {
      if (row + 1 < rows && !occupied[row + 1]?.[col]) {
        row++;
      } else {
        col++;
      }
    } else {
      lastWinner = outcome;
      currentColumnStart = currentColumnStart + 1;
      col = currentColumnStart;
      while (occupied[0]?.[col]) {
        col++;
      }
      currentColumnStart = col;
      row = 0;
    }

    if (occupied[row]) {
      occupied[row][col] = true;
    }

    bigRoadCells.push({
      winner: outcome,
      tieCount: pendingTiesAtStart,
      row,
      col
    });
    pendingTiesAtStart = 0;

    pushDerivedForCell(row, col, 1, bigEyeSignals);
    pushDerivedForCell(row, col, 2, smallRoadSignals);
    pushDerivedForCell(row, col, 3, cockroachSignals);
  };

  const parsed: BaccaratOutcome[] = new Array(chrono.length);
  for (let i = 0; i < chrono.length; i++) {
    parsed[i] = parseBaccaratResult(chrono[i].result);
  }

  for (let i = 0; i < startIdx; i++) {
    advanceRoadWithOutcome(parsed[i]);
  }

  const candidateCount = CANDIDATE_PATTERNS.length;
  const totalOccArr = new Int32Array(candidateCount);
  const winsArr = new Int32Array(candidateCount);
  const lossesArr = new Int32Array(candidateCount);
  const tiesArr = new Int32Array(candidateCount);
  const recentWinsArr = new Int32Array(candidateCount);
  const recentLossesArr = new Int32Array(candidateCount);
  const recentCutoffIdx = Math.max(startIdx, chrono.length - 40);
  const lastPredArr: Array<'PLAYER' | 'BANKER' | 'TIE'> = new Array(candidateCount).fill('BANKER');
  const markovBuf = new Uint8Array(60);

  let lastDecisiveWinner: 'P' | 'B' | null = null;
  for (let i = 0; i < startIdx; i++) {
    if (parsed[i] === 'P' || parsed[i] === 'B') {
      lastDecisiveWinner = parsed[i] as 'P' | 'B';
    }
  }

  const recordPrediction = (
    cIdx: number,
    prediction: 'PLAYER' | 'BANKER' | 'TIE' | null,
    actualResult: BaccaratOutcome,
    isRecentRound: boolean
  ) => {
    if (!prediction) return;
    totalOccArr[cIdx]++;
    lastPredArr[cIdx] = prediction;
    if (actualResult === 'T') {
      tiesArr[cIdx]++;
    } else if (
      (prediction === 'BANKER' && actualResult === 'B') ||
      (prediction === 'PLAYER' && actualResult === 'P')
    ) {
      winsArr[cIdx]++;
      if (isRecentRound) recentWinsArr[cIdx]++;
    } else {
      lossesArr[cIdx]++;
      if (isRecentRound) recentLossesArr[cIdx]++;
    }
  };

  for (let i = startIdx; i < chrono.length; i++) {
    const actualResult = parsed[i];
    const isRecentRound = i >= recentCutoffIdx;
    const lastRes = i >= 1 ? parsed[i - 1] : 'P';
    const prevRes = i >= 2 ? parsed[i - 2] : 'P';
    const thirdRes = i >= 3 ? parsed[i - 3] : 'P';
    const fourthRes = i >= 4 ? parsed[i - 4] : 'P';

    const beLen = bigEyeSignals.length;
    const srLen = smallRoadSignals.length;
    const crLen = cockroachSignals.length;
    const lastBE = beLen >= 1 ? bigEyeSignals[beLen - 1] : null;
    const prevBE = beLen >= 2 ? bigEyeSignals[beLen - 2] : null;
    const lastSR = srLen >= 1 ? smallRoadSignals[srLen - 1] : null;
    const prevSR = srLen >= 2 ? smallRoadSignals[srLen - 2] : null;
    const lastCR = crLen >= 1 ? cockroachSignals[crLen - 1] : null;
    const prevCR = crLen >= 2 ? cockroachSignals[crLen - 2] : null;

    const followDecisive: 'PLAYER' | 'BANKER' | null =
      lastDecisiveWinner === 'B' ? 'BANKER' : lastDecisiveWinner === 'P' ? 'PLAYER' : null;
    const invertDecisive: 'PLAYER' | 'BANKER' | null =
      lastDecisiveWinner === 'B' ? 'PLAYER' : lastDecisiveWinner === 'P' ? 'BANKER' : null;

    // 0. bigroad_dragon_banker
    if (i >= 3 && thirdRes === 'B' && prevRes === 'B' && lastRes === 'B') {
      recordPrediction(0, 'BANKER', actualResult, isRecentRound);
    }
    // 1. bigroad_dragon_player
    if (i >= 3 && thirdRes === 'P' && prevRes === 'P' && lastRes === 'P') {
      recordPrediction(1, 'PLAYER', actualResult, isRecentRound);
    }
    // 2. bigroad_ping_pong & 3. bigroad_double_cut & 20. bigroad_mirror_121
    if (i >= 4 && fourthRes !== 'T' && thirdRes !== 'T' && prevRes !== 'T' && lastRes !== 'T') {
      if (fourthRes === 'P' && thirdRes === 'B' && prevRes === 'P' && lastRes === 'B') {
        recordPrediction(2, 'PLAYER', actualResult, isRecentRound);
      } else if (fourthRes === 'B' && thirdRes === 'P' && prevRes === 'B' && lastRes === 'P') {
        recordPrediction(2, 'BANKER', actualResult, isRecentRound);
      } else if (fourthRes === 'P' && thirdRes === 'P' && prevRes === 'B' && lastRes === 'B') {
        recordPrediction(3, 'PLAYER', actualResult, isRecentRound);
      } else if (fourthRes === 'B' && thirdRes === 'B' && prevRes === 'P' && lastRes === 'P') {
        recordPrediction(3, 'BANKER', actualResult, isRecentRound);
      } else if (fourthRes === 'P' && thirdRes === 'B' && prevRes === 'B' && lastRes === 'P') {
        recordPrediction(20, 'PLAYER', actualResult, isRecentRound);
      } else if (fourthRes === 'B' && thirdRes === 'P' && prevRes === 'P' && lastRes === 'B') {
        recordPrediction(20, 'BANKER', actualResult, isRecentRound);
      }
    }
    // 4. bigeye_red_dominance
    if (beLen >= 2 && lastBE === 'RED' && prevBE === 'RED') {
      recordPrediction(4, lastRes === 'B' ? 'BANKER' : 'PLAYER', actualResult, isRecentRound);
    }
    // 5. bigeye_blue_break
    if (beLen >= 2 && lastBE === 'BLUE' && prevBE === 'BLUE') {
      recordPrediction(5, lastRes === 'B' ? 'PLAYER' : 'BANKER', actualResult, isRecentRound);
    }
    // 6. smallroad_red_symmetry
    if (srLen >= 2 && lastSR === 'RED' && prevSR === 'RED') {
      recordPrediction(6, lastRes === 'B' ? 'BANKER' : 'PLAYER', actualResult, isRecentRound);
    }
    // 7. cockroach_red_bar
    if (crLen >= 2 && lastCR === 'RED' && prevCR === 'RED') {
      recordPrediction(7, lastRes === 'B' ? 'BANKER' : 'PLAYER', actualResult, isRecentRound);
    }
    // 8. confluence_triple_red
    if (lastBE === 'RED' && lastSR === 'RED' && lastCR === 'RED') {
      recordPrediction(8, lastRes === 'B' ? 'BANKER' : 'PLAYER', actualResult, isRecentRound);
    }
    // 9. confluence_double_red_bigroad
    if (i >= 2 && lastRes === prevRes && lastBE === 'RED') {
      recordPrediction(9, lastRes === 'B' ? 'BANKER' : 'PLAYER', actualResult, isRecentRound);
    }
    // 10. bead_ppb_break
    if (i >= 3 && thirdRes === 'P' && prevRes === 'P' && lastRes === 'B') {
      recordPrediction(10, 'BANKER', actualResult, isRecentRound);
    }
    // 11. bead_bbp_break
    if (i >= 3 && thirdRes === 'B' && prevRes === 'B' && lastRes === 'P') {
      recordPrediction(11, 'PLAYER', actualResult, isRecentRound);
    }
    // 12. baccarat_markov_chain_predictor (2nd-order state transition over up to 60 rounds)
    if (i >= 15) {
      const winStart = i > 60 ? i - 60 : 0;
      let wLen = 0;
      for (let k = winStart; k < i; k++) {
        const o = parsed[k];
        if (o === 'P') markovBuf[wLen++] = 0;
        else if (o === 'B') markovBuf[wLen++] = 1;
      }
      if (wLen >= 5) {
        const targetA = markovBuf[wLen - 2];
        const targetB = markovBuf[wLen - 1];
        let pCnt = 0;
        let bCnt = 0;
        const limit = wLen - 2;
        for (let t = 0; t < limit; t++) {
          if (markovBuf[t] === targetA && markovBuf[t + 1] === targetB) {
            if (markovBuf[t + 2] === 0) pCnt++;
            else bCnt++;
          }
        }
        const total = pCnt + bCnt;
        if (total >= 3) {
          if (pCnt / total >= 0.65) {
            recordPrediction(12, 'PLAYER', actualResult, isRecentRound);
          } else if (bCnt / total >= 0.65) {
            recordPrediction(12, 'BANKER', actualResult, isRecentRound);
          }
        }
      }
    }
    // 13. bigroad_dragon_break_banker
    if (i >= 4 && fourthRes === 'B' && thirdRes === 'B' && prevRes === 'B' && lastRes === 'B') {
      recordPrediction(13, 'PLAYER', actualResult, isRecentRound);
    }
    // 14. bigroad_dragon_break_player
    if (i >= 4 && fourthRes === 'P' && thirdRes === 'P' && prevRes === 'P' && lastRes === 'P') {
      recordPrediction(14, 'BANKER', actualResult, isRecentRound);
    }
    // 15. smallroad_blue_break
    if (srLen >= 2 && lastSR === 'BLUE' && prevSR === 'BLUE' && invertDecisive) {
      recordPrediction(15, invertDecisive, actualResult, isRecentRound);
    }
    // 16. cockroach_blue_bar
    if (crLen >= 2 && lastCR === 'BLUE' && prevCR === 'BLUE' && invertDecisive) {
      recordPrediction(16, invertDecisive, actualResult, isRecentRound);
    }
    // 17. confluence_triple_blue
    if (lastBE === 'BLUE' && lastSR === 'BLUE' && lastCR === 'BLUE' && invertDecisive) {
      recordPrediction(17, invertDecisive, actualResult, isRecentRound);
    }
    // 18 & 19. confluence_majority_red / confluence_majority_blue (2-of-3 derived roads)
    if (lastBE && lastSR && lastCR) {
      const redCount = (lastBE === 'RED' ? 1 : 0) + (lastSR === 'RED' ? 1 : 0) + (lastCR === 'RED' ? 1 : 0);
      if (redCount >= 2 && followDecisive) {
        recordPrediction(18, followDecisive, actualResult, isRecentRound);
      } else if (redCount <= 1 && invertDecisive) {
        recordPrediction(19, invertDecisive, actualResult, isRecentRound);
      }
    }
    // 21. bead_post_tie_momentum
    if (i >= 2 && lastRes === 'T' && (prevRes === 'P' || prevRes === 'B')) {
      recordPrediction(21, prevRes === 'B' ? 'BANKER' : 'PLAYER', actualResult, isRecentRound);
    }

    advanceRoadWithOutcome(actualResult);
    if (actualResult === 'P' || actualResult === 'B') {
      lastDecisiveWinner = actualResult;
    }
  }

  const minedResults: MinedBaccaratPattern[] = [];
  const rankScoreById = new Map<string, number>();

  for (let cIdx = 0; cIdx < candidateCount; cIdx++) {
    const candidate = CANDIDATE_PATTERNS[cIdx];
    const totalOccurrences = totalOccArr[cIdx];
    const wins = winsArr[cIdx];
    const losses = lossesArr[cIdx];
    const ties = tiesArr[cIdx];
    const recentWins = recentWinsArr[cIdx];
    const recentLosses = recentLossesArr[cIdx];
    const recentDecisive = recentWins + recentLosses;
    const lastPredictedEntry = lastPredArr[cIdx];

    const decisiveGames = wins + losses;
    const assertiveness = decisiveGames > 0 ? Number(((wins / decisiveGames) * 100).toFixed(1)) : 0;
    const recentAssertiveness = recentDecisive > 0 ? (recentWins / recentDecisive) * 100 : assertiveness;

    // Empirical Bayes shrinkage (prior = 2W/2L = 50%) prevents tiny 1/1 or 2/2 luck from outranking solid multi-sample patterns
    const bayesWr = decisiveGames > 0 ? ((wins + 2) / (decisiveGames + 4)) * 100 : 0;
    const blendedRankScore =
      recentDecisive >= 3
        ? bayesWr * 0.6 + ((recentWins + 1.5) / (recentDecisive + 3)) * 100 * 0.4
        : bayesWr;
    rankScoreById.set(candidate.id, blendedRankScore);

    // Cold-shoe guard: if pattern failed heavily in the last 40 rounds (<42% over 4+ recent decisive entries), auto-pause it
    const collapsedRecently = recentDecisive >= 4 && recentAssertiveness < 42;
    const effectiveConfidence =
      totalOccurrences > 0
        ? Math.min(95, Math.max(0, Math.round(recentDecisive >= 3 ? assertiveness * 0.65 + recentAssertiveness * 0.35 : assertiveness)))
        : 0;

    minedResults.push({
      id: candidate.id,
      name: totalOccurrences > 0 
        ? `${candidate.nameTemplate} (${assertiveness}% - ${wins}v/${losses}d)`
        : `${candidate.nameTemplate} (Monitorando)`,
      roadSource: candidate.roadSource,
      roadSourceLabel: candidate.roadSourceLabel,
      description: candidate.description,
      predictedEntry: lastPredictedEntry,
      totalOccurrences,
      wins,
      losses,
      ties,
      assertiveness,
      confidence: effectiveConfidence,
      isActive: totalOccurrences === 0 || (assertiveness >= minWinRate && !collapsedRecently),
      ruleCode: candidate.id,
      triggerCondition: (hist: GameResult[]) => evaluateMinedPatternTrigger(candidate.id, hist)
    });
  }

  // Rank by Empirical Bayes + recent momentum score, then assertiveness, then sample volume
  minedResults.sort((a, b) => {
    const scoreA = rankScoreById.get(a.id) ?? 0;
    const scoreB = rankScoreById.get(b.id) ?? 0;
    if (Math.abs(scoreB - scoreA) > 0.25) {
      return scoreB - scoreA;
    }
    if (b.assertiveness !== a.assertiveness) {
      return b.assertiveness - a.assertiveness;
    }
    return b.totalOccurrences - a.totalOccurrences;
  });

  return minedResults;
}

/**
 * Converts mined Baccarat patterns into standard `Strategy` objects for the store/engine.
 */
export function convertMinedPatternsToStrategies(mined: MinedBaccaratPattern[]): Strategy[] {
  // Exclui automaticamente padrões minerados com assertividade abaixo de 40% apenas quando testados com 5+ ocorrências
  const filtered = mined.filter(m => m.totalOccurrences < 5 || m.assertiveness >= 40);
  return filtered.map(m => {
    const payoutMultiplier = m.predictedEntry === 'BANKER' ? 0.95 : m.predictedEntry === 'TIE' ? 8 : 1;
    const decisiveCount = m.predictedEntry === 'TIE' ? m.totalOccurrences : (m.wins + m.losses);
    const roi = decisiveCount > 0
      ? Number((((m.wins * payoutMultiplier - m.losses) / decisiveCount) * 100).toFixed(1))
      : 0;

    return {
      id: `mined-baccarat-${m.id}`,
      name: m.name,
      gameType: GameType.BACCARAT,
      rules: {
        baccaratPattern: [
          { r: 0, c: 0, type: m.predictedEntry === 'BANKER' ? 'B' : m.predictedEntry === 'TIE' ? 'T' : 'P' },
          { r: 0, c: 1, type: '?' }
        ],
        minedId: m.id,
        roadSource: m.roadSource,
        predictedEntry: m.predictedEntry
      },
      isActive: m.isActive,
      isCustom: true,
      createdAt: Date.now(),
      performance: {
        totalEntries: m.totalOccurrences,
        wins: m.wins,
        losses: m.losses,
        winRate: m.assertiveness,
        roi,
        maxDrawdown: m.losses * 1.5
      }
    };
  });
}
