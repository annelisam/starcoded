// Spread facts for the reader, computed before the model is called.
// The method follows A. E. Waite's The Pictorial Key to the Tarot, Joan Bunning's
// Learning the Tarot, the Biddy Tarot seven-step reading, elemental dignities in
// the Golden Dawn's Book T, Benebell Wen on dignities and reversals, and Mary K. Greer
// on reversals and how cards combine.

import { CARDS, getCard, type Suit } from "./cards.ts";

export type ElementName = "fire" | "water" | "air" | "earth";
export type Dignity = "strong" | "oppose" | "neutral";

const SUIT_ELEMENT: Record<Suit, ElementName> = {
  wands: "fire",
  cups: "water",
  swords: "air",
  pentacles: "earth",
};

const SUITS: Suit[] = ["wands", "cups", "swords", "pentacles"];

const PIP_NUMBER: Record<string, number> = {
  ace: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};

const COURT = new Set(["page", "knight", "queen", "king"]);

// Rider-Waite-Smith numbering. Strength is 8 and Justice is 11.
const MAJOR_NUMBER: Record<string, number> = {
  "the-fool": 0,
  "the-magician": 1,
  "the-high-priestess": 2,
  "the-empress": 3,
  "the-emperor": 4,
  "the-hierophant": 5,
  "the-lovers": 6,
  "the-chariot": 7,
  strength: 8,
  "the-hermit": 9,
  "wheel-of-fortune": 10,
  justice: 11,
  "the-hanged-man": 12,
  death: 13,
  temperance: 14,
  "the-devil": 15,
  "the-tower": 16,
  "the-star": 17,
  "the-moon": 18,
  "the-sun": 19,
  judgement: 20,
  "the-world": 21,
};

export type FactPosition = { name: string; meaning: string; clarifies?: number };

export type FactCard = {
  index: number;
  name: string;
  reversed: boolean;
  position: string;
  positionMeaning: string;
  arcana: "major" | "minor";
  suit: Suit | null;
  element: ElementName | null;
  /** Pip or major number. Court cards have none. */
  number: number | null;
  /** Pip name or court rank. Majors have none. */
  rank: string | null;
  court: boolean;
  /** Position name of the card this one clarifies, when the layout says so. */
  clarifies: string | null;
};

export type FactPair = {
  left: string;
  right: string;
  leftElement: ElementName | null;
  rightElement: ElementName | null;
  dignity: Dignity;
};

export type FactRepeat = { label: string; cards: string[] };

export type SpreadFacts = {
  cards: FactCard[];
  majors: number;
  minors: number;
  reversals: number;
  suits: Record<Suit, number>;
  missingSuits: Suit[];
  courts: string[];
  repeats: FactRepeat[];
  pairs: FactPair[];
  clarifiers: { card: string; parent: string }[];
};

export function elementOf(suit: Suit | null | undefined): ElementName | null {
  return suit ? SUIT_ELEMENT[suit] : null;
}

/** Same element is strong. Fire and water oppose. Air and earth oppose. The rest are neutral. */
export function dignity(a: ElementName | null, b: ElementName | null): Dignity {
  if (!a || !b) return "neutral";
  if (a === b) return "strong";
  const oppose =
    (a === "fire" && b === "water") ||
    (a === "water" && b === "fire") ||
    (a === "air" && b === "earth") ||
    (a === "earth" && b === "air");
  return oppose ? "oppose" : "neutral";
}

function rankOf(id: string, arcana: "major" | "minor"): { number: number | null; rank: string | null; court: boolean } {
  if (arcana === "major") return { number: MAJOR_NUMBER[id] ?? null, rank: null, court: false };
  const rank = id.split("-of-")[0] ?? "";
  if (COURT.has(rank)) return { number: null, rank, court: true };
  return { number: PIP_NUMBER[rank] ?? null, rank: rank || null, court: false };
}

function neighborPairs(count: number, pairs?: [number, number][]): [number, number][] {
  const source = pairs?.length ? pairs : Array.from({ length: Math.max(0, count - 1) }, (_, i) => [i, i + 1] as [number, number]);
  return source.filter(([a, b]) => a >= 0 && b >= 0 && a < count && b < count && a !== b);
}

export function analyzeSpread(
  positions: FactPosition[],
  cards: { id: string; reversed: boolean }[],
  pairs?: [number, number][],
): SpreadFacts {
  const placed: FactCard[] = cards.map((pick, index) => {
    const card = getCard(pick.id);
    if (!card) throw new Error(`Unknown card: ${pick.id}`);
    const position = positions[index] ?? { name: `position ${index + 1}`, meaning: "" };
    const rank = rankOf(card.id, card.arcana);
    const parentIndex = position.clarifies;
    const parent = parentIndex !== undefined ? positions[parentIndex] : undefined;
    return {
      index,
      name: card.name.toLowerCase(),
      reversed: pick.reversed,
      position: position.name,
      positionMeaning: position.meaning,
      arcana: card.arcana,
      suit: card.suit ?? null,
      element: elementOf(card.suit),
      number: rank.number,
      rank: rank.rank,
      court: rank.court,
      clarifies: parent ? parent.name : null,
    };
  });

  const suits = { wands: 0, cups: 0, swords: 0, pentacles: 0 } as Record<Suit, number>;
  for (const card of placed) {
    if (card.suit) suits[card.suit] += 1;
  }

  const repeats = new Map<string, string[]>();
  const addRepeat = (label: string, name: string) => {
    const list = repeats.get(label) ?? [];
    list.push(name);
    repeats.set(label, list);
  };
  for (const card of placed) {
    if (card.number !== null) addRepeat(String(card.number), card.name);
    if (card.court && card.rank) addRepeat(card.rank, card.name);
  }

  return {
    cards: placed,
    majors: placed.filter((card) => card.arcana === "major").length,
    minors: placed.filter((card) => card.arcana === "minor").length,
    reversals: placed.filter((card) => card.reversed).length,
    suits,
    missingSuits: SUITS.filter((suit) => suits[suit] === 0),
    courts: placed.filter((card) => card.court).map((card) => `${card.name} (${card.position})`),
    repeats: [...repeats.entries()]
      .filter(([, names]) => names.length > 1)
      .map(([label, names]) => ({ label, cards: names })),
    pairs: neighborPairs(placed.length, pairs).map(([a, b]) => {
      const left = placed[a];
      const right = placed[b];
      return {
        left: `${left.position} (${left.name}, ${left.element ?? "no suit"})`,
        right: `${right.position} (${right.name}, ${right.element ?? "no suit"})`,
        leftElement: left.element,
        rightElement: right.element,
        dignity: dignity(left.element, right.element),
      };
    }),
    clarifiers: placed
      .filter((card) => card.clarifies)
      .map((card) => ({ card: `${card.name} (${card.position})`, parent: card.clarifies as string })),
  };
}

function pairLine(pair: FactPair): string {
  if (pair.dignity === "strong") {
    return `${pair.left} and ${pair.right}: strong. same element. a strong pairing amplifies the good or the hard side.`;
  }
  if (pair.dignity === "oppose") {
    const elements = [pair.leftElement, pair.rightElement].sort().join(" and ");
    return `${pair.left} and ${pair.right}: oppose. ${elements} oppose.`;
  }
  return `${pair.left} and ${pair.right}: neutral.`;
}

export function formatSpreadFacts(facts: SpreadFacts): string {
  const suitLine = SUITS.map((suit) => `${suit} ${facts.suits[suit]} (${SUIT_ELEMENT[suit]})`).join(", ");
  const cardLines = facts.cards.map((card) => {
    const orientation = card.reversed ? "reversed" : "upright";
    const kind = card.arcana === "major" ? "major arcana" : "minor arcana";
    const suit = card.suit ? `${card.suit}, ${card.element}` : "no suit";
    const rank = card.court ? `court ${card.rank}` : card.number !== null ? `number ${card.number}` : "no rank";
    const owns = card.clarifies ? ` Clarifies ${card.clarifies}.` : "";
    return `${card.index + 1}. ${card.position} (${card.positionMeaning}): ${card.name}, ${orientation}. ${kind}, ${suit}, ${rank}.${owns}`;
  });
  const repeats = facts.repeats.length
    ? facts.repeats.map((repeat) => `${repeat.label} on ${repeat.cards.join(" and ")}`).join("; ")
    : "none";
  const clarifiers = facts.clarifiers.length
    ? facts.clarifiers.map((item) => `${item.card} belongs to ${item.parent}`).join("; ")
    : "none";
  const pairs = facts.pairs.length ? facts.pairs.map(pairLine).map((line) => `- ${line}`).join("\n") : "- none";

  return [
    "Spread facts, computed from these cards. Do not contradict them.",
    `Cards: ${facts.cards.length}. Majors: ${facts.majors}. Minors: ${facts.minors}. Reversals: ${facts.reversals}.`,
    `Suits and elements: ${suitLine}. Missing suits: ${facts.missingSuits.length ? facts.missingSuits.join(", ") : "none"}.`,
    `Court cards: ${facts.courts.length ? facts.courts.join(", ") : "none"}.`,
    `Repeated numbers or ranks: ${repeats}.`,
    `Clarifiers: ${clarifiers}.`,
    "",
    ...cardLines,
    "",
    "Elemental relationships between neighboring cards:",
    pairs,
  ].join("\n");
}

/** Every major in the deck has a number. Used by tests and kept here so the map cannot drift. */
export function majorsMissingNumbers(): string[] {
  return CARDS.filter((card) => card.arcana === "major" && MAJOR_NUMBER[card.id] === undefined).map((card) => card.id);
}
