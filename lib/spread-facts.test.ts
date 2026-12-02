import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { getSpread } from "./spreads.ts";
import { analyzeSpread, dignity, elementOf, formatSpreadFacts, majorsMissingNumbers } from "./spread-facts.ts";

const ppf = [
  { name: "past", meaning: "what led here" },
  { name: "present", meaning: "where things stand now" },
  { name: "future", meaning: "where this is heading on its current course" },
];

describe("elemental dignities", () => {
  it("maps suits to elements", () => {
    assert.equal(elementOf("wands"), "fire");
    assert.equal(elementOf("cups"), "water");
    assert.equal(elementOf("swords"), "air");
    assert.equal(elementOf("pentacles"), "earth");
    assert.equal(elementOf(null), null);
  });

  it("treats the same element as strong and the two classic pairs as opposing", () => {
    assert.equal(dignity("fire", "fire"), "strong");
    assert.equal(dignity("water", "water"), "strong");
    assert.equal(dignity("fire", "water"), "oppose");
    assert.equal(dignity("water", "fire"), "oppose");
    assert.equal(dignity("air", "earth"), "oppose");
    assert.equal(dignity("earth", "air"), "oppose");
    assert.equal(dignity("fire", "air"), "neutral");
    assert.equal(dignity("earth", "water"), "neutral");
    assert.equal(dignity("fire", null), "neutral");
  });
});

describe("analyzeSpread", () => {
  it("counts a reversal and two cards of the same suit", () => {
    const facts = analyzeSpread(ppf, [
      { id: "eight-of-pentacles", reversed: true },
      { id: "nine-of-pentacles", reversed: false },
      { id: "two-of-wands", reversed: false },
    ]);
    assert.equal(facts.majors, 0);
    assert.equal(facts.minors, 3);
    assert.equal(facts.reversals, 1);
    assert.deepEqual(facts.suits, { wands: 1, cups: 0, swords: 0, pentacles: 2 });
    assert.deepEqual(facts.missingSuits, ["cups", "swords"]);
    assert.deepEqual(facts.courts, []);
    assert.deepEqual(facts.repeats, []);
    assert.equal(facts.clarifiers.length, 0);
    assert.equal(facts.cards[0].reversed, true);
    assert.equal(facts.cards[0].element, "earth");
    assert.equal(facts.cards[0].number, 8);
    assert.equal(facts.pairs.length, 2);
    assert.equal(facts.pairs[0].dignity, "strong");
    assert.equal(facts.pairs[1].dignity, "neutral");
  });

  it("marks fire against water, and a major as neutral", () => {
    const facts = analyzeSpread(ppf, [
      { id: "ace-of-wands", reversed: false },
      { id: "ace-of-cups", reversed: true },
      { id: "the-tower", reversed: false },
    ]);
    assert.equal(facts.pairs[0].dignity, "oppose");
    assert.equal(facts.pairs[1].dignity, "neutral");
    assert.equal(facts.majors, 1);
    assert.equal(facts.reversals, 1);
    assert.equal(facts.cards[2].number, 16);
    assert.equal(facts.cards[2].element, null);
  });

  it("groups repeated numbers and court ranks", () => {
    const facts = analyzeSpread(ppf, [
      { id: "eight-of-swords", reversed: false },
      { id: "strength", reversed: false },
      { id: "knight-of-wands", reversed: false },
    ]);
    assert.deepEqual(facts.repeats, [{ label: "8", cards: ["eight of swords", "strength"] }]);
    assert.deepEqual(facts.courts, ["knight of wands (future)"]);

    const knights = analyzeSpread(
      [
        { name: "one", meaning: "a" },
        { name: "two", meaning: "b" },
      ],
      [
        { id: "knight-of-cups", reversed: false },
        { id: "knight-of-swords", reversed: true },
      ],
    );
    assert.deepEqual(knights.repeats, [{ label: "knight", cards: ["knight of cups", "knight of swords"] }]);
    assert.equal(knights.reversals, 1);
  });

  it("attaches a clarifier to its parent card", () => {
    const facts = analyzeSpread(
      [
        { name: "present", meaning: "the heart of it" },
        { name: "clarifier", meaning: "a closer look", clarifies: 0 },
      ],
      [
        { id: "the-tower", reversed: true },
        { id: "page-of-cups", reversed: false },
      ],
    );
    assert.equal(facts.cards[1].clarifies, "present");
    assert.deepEqual(facts.clarifiers, [{ card: "page of cups (clarifier)", parent: "present" }]);
    assert.match(formatSpreadFacts(facts), /page of cups \(clarifier\) belongs to present/);
  });

  it("uses a spread's own neighbor pairs and the celtic cross clarifier", () => {
    const cross = getSpread("five-card-cross");
    assert.ok(cross);
    const facts = analyzeSpread(
      cross.positions,
      cross.positions.map(() => ({ id: "ace-of-wands", reversed: false })),
      cross.pairs,
    );
    assert.equal(facts.pairs.length, 4);
    assert.ok(facts.pairs.every((pair) => pair.left.startsWith("present")));

    const celtic = getSpread("celtic-cross");
    assert.ok(celtic);
    const laid = analyzeSpread(
      celtic.positions,
      celtic.positions.map((position, index) => ({
        id: index === 1 ? "page-of-cups" : "the-fool",
        reversed: false,
      })),
      celtic.pairs,
    );
    assert.equal(laid.clarifiers.length, 1);
    assert.equal(laid.clarifiers[0].parent, "present");
    assert.ok(laid.pairs.some((pair) => pair.left.startsWith("present") && pair.right.startsWith("challenge")));
  });

  it("formats the strong-pairing note and the missing suits", () => {
    const text = formatSpreadFacts(
      analyzeSpread(ppf, [
        { id: "eight-of-pentacles", reversed: true },
        { id: "nine-of-pentacles", reversed: false },
        { id: "two-of-wands", reversed: false },
      ]),
    );
    assert.match(text, /Majors: 0\. Minors: 3\. Reversals: 1\./);
    assert.match(text, /Missing suits: cups, swords/);
    assert.match(text, /eight of pentacles, reversed/);
    assert.match(text, /same element\. a strong pairing amplifies the good or the hard side/);
    assert.match(text, /neutral/);
    assert.doesNotMatch(text, /strong pull here/);
  });

  it("numbers every major", () => {
    assert.deepEqual(majorsMissingNumbers(), []);
  });
});
