// Topic meters ride along at the end of a streamed reading, inside a delimiter
// the model is told to emit. The prose is everything outside that block, so the
// typewriter never prints the markup. Missing or broken data becomes no meters.

export type Meter = {
  label: string;
  level: number;
  note: string;
};

export type MeterLine = {
  key: string;
  label: string;
  bar: string;
  score: string;
  note: string;
  text: string;
};

const START = "<<<meters>>>";
const END = "<<<end>>>";
const FIXED = ["love", "work", "energy", "growth"];

function cleanLabel(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const label = value
    .toLowerCase()
    .replace(/[^a-z0-9/ ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!label || label.length > 18 || !/^[a-z]/.test(label)) return null;
  return label;
}

function cleanLevel(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= 10) return value;
  if (typeof value !== "string") return null;
  const match = value.trim().match(/^(\d{1,2})(?:\s*\/\s*10)?$/);
  if (!match) return null;
  const level = Number(match[1]);
  return level <= 10 ? level : null;
}

function cleanNote(value: unknown): string {
  if (typeof value !== "string") return "";
  const note = value
    .toLowerCase()
    .replace(/[^a-z0-9' ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const words = note.split(" ").filter(Boolean);
  return words.length > 6 ? "" : words.join(" ");
}

function toMeter(label: unknown, level: unknown, note: unknown): Meter | null {
  const clean = cleanLabel(label);
  const score = cleanLevel(level);
  if (!clean || score === null) return null;
  return { label: clean, level: score, note: cleanNote(note) };
}

function finalize(meters: Meter[]): Meter[] | null {
  const seen = new Set<string>();
  const unique = meters.filter((meter) => {
    if (seen.has(meter.label)) return false;
    seen.add(meter.label);
    return true;
  });
  if (unique.length < 2) return null;
  const rank = (label: string) => {
    const index = FIXED.indexOf(label);
    return index === -1 ? FIXED.length : index;
  };
  return [...unique].sort((a, b) => rank(a.label) - rank(b.label)).slice(0, 6);
}

function parsePipeBlock(block: string): Meter[] | null {
  const meters: Meter[] = [];
  for (const line of block.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("```")) continue;
    const match = trimmed.match(/^([^|]{1,40})\|\s*([^|]{1,8})\s*(?:\|\s*(.*))?$/);
    if (!match) continue;
    const meter = toMeter(match[1], match[2], match[3] ?? "");
    if (meter) meters.push(meter);
  }
  return finalize(meters);
}

function parseBarBlock(block: string): Meter[] | null {
  const meters: Meter[] = [];
  for (const line of block.split("\n")) {
    const match = line
      .trim()
      .match(/^([a-z][a-z0-9/ ]{0,18}?)\s+[█░]{10}\s+(\d{1,2})\s*\/\s*10(?:\s+(\S.*))?$/i);
    if (!match) continue;
    const meter = toMeter(match[1], match[2], match[3] ?? "");
    if (meter) meters.push(meter);
  }
  return finalize(meters);
}

function parseJsonBlock(block: string): Meter[] | null {
  const start = block.search(/[\[{]/);
  if (start === -1) return null;
  const end = Math.max(block.lastIndexOf("}"), block.lastIndexOf("]"));
  if (end <= start) return null;
  let value: unknown;
  try {
    value = JSON.parse(block.slice(start, end + 1));
  } catch {
    return null;
  }
  const meters: Meter[] = [];
  if (Array.isArray(value)) {
    for (const item of value) {
      if (!item || typeof item !== "object") continue;
      const row = item as Record<string, unknown>;
      const meter = toMeter(row.label ?? row.topic ?? row.name, row.level ?? row.score ?? row.value, row.note ?? row.text ?? "");
      if (meter) meters.push(meter);
    }
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item && typeof item === "object" && !Array.isArray(item)) {
        const row = item as Record<string, unknown>;
        const meter = toMeter(key, row.level ?? row.score ?? row.value, row.note ?? row.text ?? "");
        if (meter) meters.push(meter);
      } else {
        const meter = toMeter(key, item, "");
        if (meter) meters.push(meter);
      }
    }
  }
  return finalize(meters);
}

export function parseMeterBlock(block: string): Meter[] | null {
  return parseJsonBlock(block) ?? parsePipeBlock(block) ?? parseBarBlock(block);
}

function isMeterLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (/^[^|\n]{1,40}\|\s*\d{1,2}(?:\s*\/\s*10)?\s*(?:\|.*)?$/.test(trimmed)) return true;
  return /^[a-z][a-z0-9/ ]{0,18}\s+[█░]{10}\s+\d{1,2}\s*\/\s*10/i.test(trimmed);
}

function isPartialMeterLine(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed || isMeterLine(trimmed)) return false;
  return /^[a-z][a-z0-9/ ]{0,18}\|\d{0,2}(?:\|[^|]*)?$/i.test(trimmed);
}

// A trailing `love|nope` or `work|11|too high` is still meter markup, even when
// the level is unusable. Drop it from the prose. Only valid lines are parsed.
function isMeterAttempt(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed) return false;
  if (isMeterLine(trimmed) || isPartialMeterLine(trimmed)) return true;
  return /^[a-z][a-z0-9/ ]{0,20}\|.*/i.test(trimmed);
}

// Pull meter lines off the end of the prose so a model that skips the
// delimiter still doesn't print raw `love|6|note` into the reading.
function peelTrailingMeters(text: string): { prose: string; block: string } | null {
  const lines = text.split("\n");
  let index = lines.length - 1;
  while (index >= 0 && lines[index].trim() === "") index--;
  if (index < 0 || !isMeterAttempt(lines[index])) return null;
  const end = index;
  while (index >= 0 && (lines[index].trim() === "" || isMeterAttempt(lines[index]))) {
    index--;
  }
  if (index >= 0 && /^meters\b/i.test(lines[index].trim())) index--;
  const block = lines
    .slice(index + 1, end + 1)
    .filter((line) => isMeterLine(line))
    .join("\n");
  return { prose: lines.slice(0, index + 1).join("\n"), block };
}

function stripPartialMarker(text: string): string {
  const max = Math.min(START.length - 1, text.length);
  for (let size = max; size >= 3; size--) {
    if (text.toLowerCase().endsWith(START.slice(0, size))) return text.slice(0, -size);
  }
  return text;
}

function stripLeadMarker(text: string): string {
  return text.replace(/^\[[^\]]*\]?\s*/, "");
}

// When the end marker never arrives, keep any real sentences and only
// treat the lines that actually look like meters as the block.
function splitLoose(rest: string): { block: string; leftover: string } {
  const meterLines: string[] = [];
  const leftover: string[] = [];
  for (const line of rest.split("\n")) {
    const trimmed = line.trim();
    if (isMeterAttempt(line) || trimmed.startsWith("```") || trimmed.toLowerCase() === END) {
      if (isMeterLine(line)) meterLines.push(line);
    } else {
      leftover.push(line);
    }
  }
  return { block: meterLines.join("\n"), leftover: leftover.join("\n").trim() };
}

export function parseReading(raw: string, streaming: boolean): { prose: string; meters: Meter[] | null } {
  const text = raw.replace(/\r\n/g, "\n");
  const lower = text.toLowerCase();
  const startAt = lower.indexOf(START);

  let prose = text;
  let block: string | null = null;
  let closed = false;

  if (startAt !== -1) {
    prose = text.slice(0, startAt);
    const rest = text.slice(startAt + START.length);
    const endAt = rest.toLowerCase().indexOf(END);
    if (endAt !== -1) {
      block = rest.slice(0, endAt);
      closed = true;
    } else if (!streaming) {
      const loose = splitLoose(rest);
      block = loose.block;
      if (loose.leftover) prose = `${prose}\n\n${loose.leftover}`;
      closed = true;
    }
  } else {
    const source = streaming ? stripPartialMarker(text) : text;
    const peeled = peelTrailingMeters(source);
    if (peeled) {
      prose = peeled.prose;
      if (peeled.block && !streaming) {
        block = peeled.block;
        closed = true;
      }
    } else {
      prose = source;
    }
  }

  prose = prose.replace(/\n?```[a-z0-9]*\s*$/i, "").replace(/\n+meters:?\s*$/i, "");
  prose = stripLeadMarker(prose).trim();

  return { prose, meters: block && closed ? parseMeterBlock(block) : null };
}

export function meterLines(meters: Meter[] | null): MeterLine[] {
  if (!meters || meters.length === 0) return [];
  const width = Math.max(8, ...meters.map((meter) => meter.label.length));
  return meters.map((meter) => {
    const bar = "█".repeat(meter.level) + "░".repeat(10 - meter.level);
    const score = `${meter.level}/10`.padStart(5, " ");
    const label = meter.label.padEnd(width, " ");
    const text = meter.note ? `${label}  ${bar}  ${score}  ${meter.note}` : `${label}  ${bar}  ${score}`;
    return { key: meter.label, label, bar, score, note: meter.note, text };
  });
}
