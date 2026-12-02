"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import QRCode from "qrcode";
import { CARDS, getCard, verdict } from "@/lib/cards";
import { meterLines, parseReading } from "@/lib/meters";
import { SPREADS, getSpread } from "@/lib/spreads";
import { STILL, analyze, brightness, cardRegion, regionDiff, slotRegions, toGray } from "@/lib/detect";
import { Guide, ONE_SLOT, SpreadMap } from "./spread-art";
import { Learn } from "./learn";
import { Deck } from "./deck";

type Stage = "ask" | "identifying" | "confirm" | "reading";
type Pick = { card: string; reversed: boolean; lowConfidence?: boolean };
type Photo = { dataUrl: string; base64: string };
// "spread": one photo of the whole layout. "cards": one photo per card, in position order.
type Capture = { mode: "spread" | "cards"; photos: Photo[]; thumbs?: string[]; picks?: Pick[] };
// One webcam capture. `pick` arrives once the card has been recognized.
type Shot = { id: number; photo: Photo; thumb: string; status: "pending" | "done" | "error"; pick: Pick | null };
type Flyer = { src: string; from: DOMRect; to: DOMRect; index: number };

const SPREAD_EDGE = 1568;
const CARD_EDGE = 1024;
const HOLD_MS = 900; // how long a card must sit still in the outline before it is captured
const SAMPLE_MS = 120;
const SAMPLE_W = 192;
const DARK = 55; // average brightness below this gets a lighting tip
const NEW_THING = 15; // how much the outline must change from the card-free scene before it is worth checking
const SETTLE_MS = 1000; // how long a card-free scene must hold still before it becomes the reference
const WARMUP_MS = 2500; // webcams open dark and brighten, so the first moments are ignored
const CHECK_GAP_MS = 1500; // shortest pause between two automatic checks
const MAX_MISSES = 6; // automatic checks that find no card before automatic capture pauses
const TIP_MS = 700; // shortest time a tip stays on screen, so tips do not flicker

// Shrink the photo in the browser so uploads stay small and fast.
function toPhoto(source: CanvasImageSource, width: number, height: number, maxEdge: number): Photo {
  const scale = Math.min(1, maxEdge / Math.max(width, height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  canvas.getContext("2d")!.drawImage(source, 0, 0, canvas.width, canvas.height);
  const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return { dataUrl, base64: dataUrl.split(",")[1] };
}

// Cut the outlined card out of the video frame, for the spread map.
function cropCard(v: HTMLVideoElement): string {
  const r = cardRegion(v.videoWidth, v.videoHeight);
  const canvas = document.createElement("canvas");
  canvas.width = 200;
  canvas.height = 340;
  canvas.getContext("2d")!.drawImage(v, r.x, r.y, r.w, r.h, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL("image/jpeg", 0.8);
}

function fileToPhoto(file: File): Promise<Photo> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve(toPhoto(img, img.naturalWidth, img.naturalHeight, SPREAD_EDGE));
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("unreadable"));
    };
    img.src = url;
  });
}

// A device with a mouse or trackpad is treated as a desktop: its camera faces the person, not the table.
// The answer is read once per page load, so the capture options never switch in the middle of a session.
const FINE_POINTER = "(hover: hover) and (pointer: fine)";
let desktop: boolean | null = null;
const noSubscription = () => () => {};
function useIsDesktop() {
  return useSyncExternalStore(
    noSubscription,
    () => (desktop ??= window.matchMedia(FINE_POINTER).matches),
    () => false,
  );
}

const cardLabel = (p: Pick | null) => {
  const card = p && getCard(p.card);
  return card ? `${card.name}${p.reversed ? " reversed" : ""}` : "";
};

const WAIT_STEPS = ["finding the cards", "identifying them", "reading them"];

function paragraphs(text: string) {
  return text
    .split(/\n{2,}/)
    .map((para) => para.trim())
    .filter(Boolean)
    .map((para, i) => <p key={i}>{para}</p>);
}

function WaitSteps({ current, live = false }: { current: number; live?: boolean }) {
  return (
    <ol className="steps" aria-live={live ? "polite" : undefined}>
      {WAIT_STEPS.map((label, i) => (
        <li
          key={label}
          className={i < current ? "is-done" : i === current ? "is-now" : undefined}
          aria-current={i === current ? "step" : undefined}
        >
          <span className="steps-index" aria-hidden="true">
            {i + 1}
          </span>
          {i === current ? <span className="dots">{label}</span> : label}
        </li>
      ))}
    </ol>
  );
}

function About() {
  return (
    <section id="about" className="about" aria-labelledby="about-title">
      <h2 id="about-title" className="display">
        about.
      </h2>
      <dl className="faq">
        <div>
          <dt>what is this?</dt>
          <dd>
            starcoded reads a tarot spread you laid out yourself. snap a photo or pick the cards, ask a question, and
            get a reading.
          </dd>
        </div>
        <div>
          <dt>do I need a deck or a camera?</dt>
          <dd>
            no. pick your cards by hand if you do not have a deck, or if a photo is hard to read. you can upload a
            picture instead of using the camera. on a computer, a QR code hands the question to your phone.
          </dd>
        </div>
        <div>
          <dt>what happens to my photo and question?</dt>
          <dd>
            they are sent to an AI to name the cards and write the reading. starcoded does not save them. the phone
            handoff keeps the question in the link on your device.
          </dd>
        </div>
        <div>
          <dt>is this a prediction?</dt>
          <dd>a reading is a mirror for reflection. it does not replace medical, legal, or financial advice.</dd>
        </div>
      </dl>
    </section>
  );
}

export default function Home() {
  const isDesktop = useIsDesktop();

  const [stage, setStage] = useState<Stage>("ask");
  const [question, setQuestion] = useState("");
  const [spreadId, setSpreadId] = useState("past-present-future");
  const [capture, setCapture] = useState<Capture | null>(null);
  const [picks, setPicks] = useState<Pick[]>([]);
  const [notes, setNotes] = useState("");
  const [reading, setReading] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [deeperOpen, setDeeperOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [waitStep, setWaitStep] = useState(0);

  // Camera
  const [camera, setCamera] = useState<"spread" | "cards" | null>(null);
  const [videoRatio, setVideoRatio] = useState(16 / 9);
  const [shots, setShotsState] = useState<Shot[]>([]);
  const [detect, setDetect] = useState<"searching" | "locking" | "checking" | "done">("searching");
  const [auto, setAuto] = useState(true);
  const [cameraNote, setCameraNote] = useState("");
  const [flash, setFlash] = useState(0);
  const [flyer, setFlyerState] = useState<Flyer | null>(null);
  const [filled, setFilled] = useState<boolean[]>([]);
  const [tip, setTip] = useState("");
  const [torch, setTorch] = useState<"none" | "off" | "on">("none");

  // Phone handoff
  const [qr, setQr] = useState<string | null>(null);

  const fileInput = useRef<HTMLInputElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const flyerEl = useRef<HTMLImageElement>(null);
  const mediaStream = useRef<MediaStream | null>(null);
  // Each photo check or reading gets a number. Starting over raises it, so a late answer
  // from an earlier reading can never overwrite the current one.
  const run = useRef(0);
  const stream = useRef<AbortController | null>(null);

  // The detection loop and async callbacks read the latest values from here.
  const live = useRef({
    shots: [] as Shot[],
    flyer: null as Flyer | null,
    phase: "searching" as "searching" | "locking" | "checking" | "cooldown",
    lastGray: null as Uint8ClampedArray | null,
    // What the outline looks like with no card in it: the person, their room, the wall behind them.
    empty: null as Uint8ClampedArray | null,
    // What the outline looked like at the last capture, to tell when that card has been taken away.
    shotGray: null as Uint8ClampedArray | null,
    lastCheck: 0,
    misses: 0,
    check: (() => {}) as (quiet?: boolean) => void,
    nextId: 1,
    session: 0,
    total: 0,
    auto: true,
    question: "",
    spreadId: "",
    slots: [] as { x: number; y: number; sideways?: boolean }[],
    torch: "none" as "none" | "off" | "on",
    takeShot: () => {},
  });

  const spread = SPREADS.find((s) => s.id === spreadId)!;
  const total = spread.positions.length;
  const yesNo = spread.id === "yes-no";
  // The reader can withhold the one-word verdict for questions where it would do harm.
  // It signals that with a leading [no-verdict] marker, which is stripped before display.
  // The same stream carries a short gist, topic meters, and a longer read. Markers stay out of the text.
  const parsedReading = parseReading(reading, streaming);
  const readingText = parsedReading.tldr;
  const deeperText = parsedReading.deep;
  const meters = meterLines(parsedReading.meters);
  const answer =
    yesNo && picks[0]?.card && reading && !reading.startsWith("[") ? verdict(picks[0].card, picks[0].reversed) : null;

  const setShots = (next: Shot[]) => {
    live.current.shots = next;
    setShotsState(next);
  };
  const setFlyer = (next: Flyer | null) => {
    live.current.flyer = next;
    setFlyerState(next);
  };

  // A phone that scanned the QR code arrives with the question and spread in the URL fragment.
  // The fragment never leaves the browser, so the question is not sent to the server by the link itself.
  useEffect(() => {
    const params = new URLSearchParams(window.location.hash.slice(1));
    const q = params.get("q");
    const s = params.get("s");
    if (!q && !s) return;
    /* eslint-disable react-hooks/set-state-in-effect */
    if (q) setQuestion(q.slice(0, 500));
    if (s && getSpread(s)) setSpreadId(s);
    /* eslint-enable react-hooks/set-state-in-effect */
    history.replaceState(null, "", window.location.pathname);
  }, []);

  const closeCamera = useCallback(() => {
    mediaStream.current?.getTracks().forEach((t) => t.stop());
    mediaStream.current = null;
    const l = live.current;
    l.session++;
    l.shots = [];
    l.flyer = null;
    l.phase = "searching";
    l.empty = null;
    l.shotGray = null;
    l.misses = 0;
    setCamera(null);
    setShotsState([]);
    setFlyerState(null);
    setDetect("searching");
    setCameraNote("");
    setFilled([]);
    setTip("");
    setTorch("none");
    setFlash(0);
  }, []);

  useEffect(() => closeCamera, [closeCamera]);

  useEffect(() => {
    if (camera && video.current && mediaStream.current) {
      video.current.srcObject = mediaStream.current;
    }
  }, [camera]);

  function chooseSpread(id: string) {
    setSpreadId(id);
    setQr(null);
    // Per-card photos are tied to the spread's positions, so they do not carry over.
    if (capture?.mode === "cards") setCapture(null);
    setPicks([]);
  }

  // Skip the camera and choose each card from the deck list.
  function pickByHand() {
    setError("");
    setQr(null);
    setCapture(null);
    setNotes("");
    setPicks((prev) =>
      prev.length === spread.positions.length ? prev : spread.positions.map(() => ({ card: "", reversed: false })),
    );
    setStage("confirm");
  }

  async function openCamera() {
    setError("");
    setQr(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      fileInput.current?.click();
      return;
    }
    try {
      mediaStream.current = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } },
        audio: false,
      });
      // Phones that expose the camera light get a flash button.
      const track = mediaStream.current.getVideoTracks()[0];
      const caps = (track.getCapabilities?.() ?? {}) as { torch?: boolean };
      setTorch(caps.torch ? "off" : "none");
      setAuto(true);
      setCamera(isDesktop ? "cards" : "spread");
    } catch {
      setError("The camera is blocked or unavailable. Upload a photo instead.");
    }
  }

  async function toggleTorch() {
    const track = mediaStream.current?.getVideoTracks()[0];
    if (!track || torch === "none") return;
    const next = torch === "on" ? "off" : "on";
    try {
      await track.applyConstraints({ advanced: [{ torch: next === "on" } as MediaTrackConstraintSet] });
      setTorch(next);
    } catch {
      setTorch("none");
    }
  }

  // All cards are captured and recognized: leave the camera with the spread filled in.
  function maybeFinish() {
    const l = live.current;
    if (l.shots.length < l.total || l.flyer || l.shots.some((s) => s.status === "pending")) return;
    const found = l.shots.map((s) => s.pick ?? { card: "", reversed: false });
    setCapture({ mode: "cards", photos: l.shots.map((s) => s.photo), thumbs: l.shots.map((s) => s.thumb), picks: found });
    setPicks(found);
    setNotes(l.shots.some((s) => !s.pick) ? "Some cards could not be read. Choose them by hand." : "");
    const ready = l.question.trim().length > 0;
    closeCamera();
    if (ready) setStage("confirm");
  }

  // Ask the reader which card is in a photo. Resolves to null when it sees no tarot card.
  async function readCard(photo: Photo, index: number): Promise<{ ok: boolean; pick: Pick | null }> {
    try {
      const res = await fetch("/api/identify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          images: [photo.base64],
          offset: index,
          mediaType: "image/jpeg",
          spreadId: live.current.spreadId,
        }),
      });
      const data = await res.json();
      return { ok: res.ok, pick: res.ok ? (data.cards?.[0] ?? null) : null };
    } catch {
      return { ok: false, pick: null };
    }
  }

  // Put a captured card into the spread: flash, then fly it to its position.
  function addShot(shot: Shot) {
    const l = live.current;
    const index = l.shots.length;
    const from = document.querySelector(".camera-frame .guide-line")?.getBoundingClientRect();
    const to = document.querySelector(`.camera-side [data-slot="${index}"]`)?.getBoundingClientRect();
    setShots([...l.shots, shot]);
    if (from && to && to.width > 0) setFlyer({ src: shot.thumb, from, to, index });
    l.phase = "cooldown";
    setFlash((n) => n + 1);
    setDetect("done");
    setCameraNote("");
  }

  // Automatic capture. Something new is sitting steady in the outline, so a frame is checked quietly.
  // Nothing is captured unless the reader confirms it is a tarot card.
  // `quiet` is the one check made as the camera opens, in case a card is already held up.
  // It shows no progress ring, because most of the time it is only looking at the person.
  async function check(quiet = false) {
    const v = video.current;
    const l = live.current;
    const index = l.shots.length;
    if (!v || !v.videoWidth || index >= l.total || l.phase === "checking") return;
    const session = l.session;
    const frame = l.lastGray;
    const photo = toPhoto(v, v.videoWidth, v.videoHeight, CARD_EDGE);
    const thumb = cropCard(v);
    l.phase = "checking";
    l.lastCheck = performance.now();
    if (!quiet) setDetect("checking");

    const { ok, pick } = await readCard(photo, index);
    // Ignore the answer if the camera closed or the person captured by hand in the meantime.
    if (l.session !== session || l.phase !== "checking" || l.shots.length !== index) return;

    if (!pick) {
      // No card in that frame. Remember the scene as card-free so it is not checked again.
      l.empty = frame;
      l.phase = "searching";
      l.misses++;
      setDetect("searching");
      if (!ok) {
        setAuto(false);
        setCameraNote("the card reader could not be reached. hold the card in the outline and press capture.");
      } else if (l.misses >= MAX_MISSES) {
        setAuto(false);
        setCameraNote("automatic capture is paused. hold the card in the outline and press capture.");
      } else if (l.misses >= 3 && !quiet) {
        setCameraNote("no card found yet. hold it flat and close enough to fill the outline.");
      }
      return;
    }

    // Every card in a deck is unique, so a repeat means the same card is still being held up.
    const twin = l.shots.findIndex((s) => s.pick?.card === pick.card);
    if (twin >= 0) {
      l.shotGray = frame;
      l.phase = "cooldown";
      setDetect("done");
      setCameraNote(`that is the same card as position ${twin + 1}. hold up card ${index + 1}.`);
      return;
    }

    l.misses = 0;
    l.shotGray = frame;
    addShot({ id: l.nextId++, photo, thumb, status: "done", pick });
    maybeFinish();
  }

  // Manual capture. The photo is always kept. An unread card can be chosen by hand on the next screen.
  async function recognize(shot: Shot, index: number) {
    const l = live.current;
    const session = l.session;
    const { pick } = await readCard(shot.photo, index);
    if (l.session !== session || !l.shots.some((s) => s.id === shot.id)) return;
    setShots(l.shots.map((s) => (s.id === shot.id ? { ...s, status: pick ? "done" : "error", pick } : s)));
    maybeFinish();
  }

  function takeShot() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    if (camera === "spread") {
      const cap: Capture = { mode: "spread", photos: [toPhoto(v, v.videoWidth, v.videoHeight, SPREAD_EDGE)] };
      live.current.auto = false; // the camera is closing, so the watcher must not fire again
      setCapture(cap);
      closeCamera();
      // With a question already typed, go straight to reading the photo.
      if (live.current.question.trim()) identify(cap);
      return;
    }
    const l = live.current;
    const index = l.shots.length;
    if (index >= l.total) return;
    const shot: Shot = {
      id: l.nextId++,
      photo: toPhoto(v, v.videoWidth, v.videoHeight, CARD_EDGE),
      thumb: cropCard(v),
      status: "pending",
      pick: null,
    };
    l.shotGray = l.lastGray;
    addShot(shot);
    recognize(shot, index);
  }

  function redoLast() {
    const l = live.current;
    setShots(l.shots.slice(0, -1));
    setFlyer(null);
    l.phase = "searching";
    setDetect("searching");
    setCameraNote("");
  }

  // Keep the values the detection loop reads up to date.
  useEffect(() => {
    const l = live.current;
    l.total = total;
    l.auto = auto;
    l.question = question;
    l.spreadId = spreadId;
    l.slots = spread.slots;
    l.torch = torch;
    l.takeShot = takeShot;
    l.check = check;
  });

  // Watch the camera and capture without a click.
  //
  // Webcam (one card at a time): the watcher learns what the outline looks like with no card in it.
  // When something new sits steady in the outline, one frame is sent to the reader. The card is
  // captured only if the reader confirms a tarot card, so a face or a hand is never captured.
  //
  // Phone (whole spread): each outline is checked for a card's straight edges, with live tips,
  // and the photo is taken once every outline is filled and the picture is steady.
  useEffect(() => {
    if (!camera) return;
    const l = live.current;
    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    let started = 0;
    let lockStart = 0;
    let misses = 0;
    let clearSince = 0;
    let quietSince = 0;
    let shownTip = "";
    let tipAt = 0;
    let shownFilled = "";

    const showTip = (next: string, now: number) => {
      if (next === shownTip || now - tipAt < TIP_MS) return;
      shownTip = next;
      tipAt = now;
      setTip(next);
    };
    const stopLocking = () => {
      if (l.phase === "locking") {
        l.phase = "searching";
        setDetect("searching");
      }
    };
    const darkTip = () =>
      l.torch === "off"
        ? "it is dark here. turn on the flash."
        : l.torch === "on"
          ? "still dark. move closer to a light."
          : "it is dark here. move closer to a light.";

    const timer = setInterval(() => {
      const v = video.current;
      if (!v || !v.videoWidth) return;
      const now = performance.now();
      if (!started) started = now;
      const w = SAMPLE_W;
      const h = Math.round((SAMPLE_W * v.videoHeight) / v.videoWidth);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      ctx.drawImage(v, 0, 0, w, h);
      const gray = toGray(ctx.getImageData(0, 0, w, h).data);
      const prev = l.lastGray && l.lastGray.length === gray.length ? l.lastGray : null;
      l.lastGray = gray;
      // Let the camera settle its exposure before judging anything.
      if (now - started < WARMUP_MS) return;
      const dark = brightness(gray) < DARK;

      if (camera === "cards") {
        const region = cardRegion(w, h);
        const fits = (g: Uint8ClampedArray | null) => (g && g.length === gray.length ? g : null);
        const still = prev ? regionDiff(gray, prev, w, h, region) < STILL : false;
        // Until the first check comes back there is no card-free reference, so the scene counts as new.
        const empty = fits(l.empty);
        const first = !empty;
        const change = empty ? regionDiff(gray, empty, w, h, region) : 255;
        const shot = fits(l.shotGray);
        const sinceShot = shot ? regionDiff(gray, shot, w, h, region) : 255;

        // Keep the card-free reference fresh while the scene is steady and looks like it.
        if (still && change < NEW_THING / 2 && l.phase === "searching") {
          if (!quietSince) quietSince = now;
          if (now - quietSince > SETTLE_MS) {
            l.empty = gray;
            quietSince = now;
          }
        } else {
          quietSince = 0;
        }

        const somethingNew = change > NEW_THING && sinceShot > NEW_THING;
        showTip(dark ? darkTip() : somethingNew && !still && l.phase === "searching" ? "hold steady." : "", now);

        if (!l.auto || l.shots.length >= l.total) return stopLocking();
        if (l.phase === "checking") return;
        if (l.phase === "cooldown") {
          // Wait until the captured card has been taken away or swapped for another.
          if (sinceShot > NEW_THING) {
            if (!clearSince) clearSince = now;
            if (now - clearSince > 400) {
              // The card has left. The next one only has to differ from the card-free scene.
              l.phase = "searching";
              l.shotGray = null;
              clearSince = 0;
              setDetect("searching");
            }
          } else {
            clearSince = 0;
          }
          return;
        }
        if (somethingNew && still && !dark && now - l.lastCheck > CHECK_GAP_MS) {
          misses = 0;
          if (l.phase !== "locking") {
            l.phase = "locking";
            lockStart = now;
            if (!first) setDetect("locking");
          } else if (now - lockStart >= HOLD_MS) {
            l.check(first);
          }
        } else if (l.phase === "locking" && ++misses > 2) {
          stopLocking();
        }
        return;
      }

      // Whole spread on a table.
      // Overlapping outlines (the celtic cross) hide each other's edges, so those spreads get tips only.
      const traceable = !l.slots.some((s) => s.sideways);
      const regions = slotRegions(l.slots, w, h);
      const results = regions.map((r) => analyze(gray, prev, w, h, r));
      const inPlace = results.filter((r) => r.aligned).length;
      const allIn = traceable && inPlace === regions.length;
      const still = Math.max(...results.map((r) => r.motion)) < STILL;

      if (traceable) {
        const key = results.map((r) => (r.aligned ? 1 : 0)).join("");
        if (key !== shownFilled) {
          shownFilled = key;
          setFilled(results.map((r) => r.aligned));
        }
      }

      let next = "";
      if (dark) next = darkTip();
      else if (!traceable || allIn) next = still ? "" : "hold steady.";
      else if (inPlace > 0)
        next = `${inPlace} of ${regions.length} cards are in place. move until every card sits in its outline.`;
      showTip(next, now);

      if (!l.auto || !traceable) return stopLocking();
      if (allIn && still && !dark) {
        misses = 0;
        if (l.phase !== "locking") {
          l.phase = "locking";
          lockStart = now;
          setDetect("locking");
        } else if (now - lockStart >= HOLD_MS) {
          l.takeShot();
        }
      } else if (l.phase === "locking" && ++misses > 2) {
        stopLocking();
      }
    }, SAMPLE_MS);

    return () => clearInterval(timer);
  }, [camera]);

  // Camera notes are advice for the moment. They fade so they never sit over the next attempt.
  useEffect(() => {
    if (!cameraNote) return;
    const t = setTimeout(() => setCameraNote(""), 6000);
    return () => clearTimeout(t);
  }, [cameraNote]);

  // Fly the captured card from the camera outline to its place in the spread map.
  useLayoutEffect(() => {
    const el = flyerEl.current;
    if (!el || !flyer) return;
    const { from, to } = flyer;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const anim = el.animate(
      [
        {
          transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})`,
        },
        { transform: "none" },
      ],
      { duration: still ? 1 : 650, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
    anim.onfinish = () => {
      live.current.flyer = null;
      setFlyerState(null);
      maybeFinish();
    };
    return () => anim.cancel();
    // maybeFinish only reads refs, so it does not need to be a dependency.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flyer]);

  async function onFile(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setError("");
    setQr(null);
    try {
      setCapture({ mode: "spread", photos: [await fileToPhoto(file)] });
    } catch {
      setError("That file could not be opened as a photo. Try a JPEG or PNG.");
    }
  }

  async function showQr() {
    setError("");
    const params = new URLSearchParams({ s: spreadId });
    if (question.trim()) params.set("q", question.trim());
    const url = `${window.location.origin}/#${params.toString()}`;
    try {
      setQr(await QRCode.toDataURL(url, { margin: 1, width: 480, color: { dark: "#000000", light: "#ffffff" } }));
    } catch {
      setError("The QR code could not be made. Open this page on your phone instead.");
    }
  }

  async function identify(cap: Capture | null = capture) {
    const capture = cap;
    if (!capture) return;
    setError("");
    if (capture.picks) {
      // Webcam cards were already recognized one by one.
      setPicks(capture.picks);
      setStage("confirm");
      return;
    }
    const mine = ++run.current;
    setWaitStep(0);
    setStage("identifying");
    // One request does the whole scan. The second step is only a way to show that it is still working.
    const stepTimer = window.setTimeout(() => {
      if (run.current === mine) setWaitStep(1);
    }, 4500);
    try {
      const images = capture.photos.map((p) => p.base64);
      const res = await fetch("/api/identify", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(capture.mode === "cards" ? { images } : { image: images[0] }),
          mediaType: "image/jpeg",
          spreadId,
        }),
      });
      const data = await res.json();
      if (run.current !== mine) return;
      if (!res.ok) throw new Error(data.error);
      const found: (Pick | null)[] = data.cards;
      const seen = found.filter(Boolean).length;
      setPicks(spread.positions.map((_, i) => found[i] ?? { card: "", reversed: false }));
      setNotes(
        seen === 0
          ? "No tarot cards were found. Retake the photo in brighter light, or choose the cards by hand."
          : seen < total
            ? `Only ${seen} of ${total} cards were found. Retake the photo in brighter light with every card in frame, or choose the missing cards by hand.`
            : data.notes,
      );
      setStage("confirm");
    } catch (err) {
      if (run.current !== mine) return;
      setError(err instanceof Error && err.message ? err.message : "The photo could not be read. Try again.");
      setStage("ask");
    } finally {
      window.clearTimeout(stepTimer);
    }
  }

  async function interpret() {
    if (!question.trim() || picks.length === 0 || picks.some((p) => !p.card)) return;
    const mine = ++run.current;
    stream.current?.abort();
    const controller = new AbortController();
    stream.current = controller;
    setError("");
    setReading("");
    setDeeperOpen(false);
    setCopied(false);
    setStage("reading");
    setStreaming(true);
    try {
      const res = await fetch("/api/reading", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question, spreadId, cards: picks.map(({ card, reversed }) => ({ card, reversed })) }),
        signal: controller.signal,
      });
      if (!res.ok || !res.body) {
        const data = await res.json().catch(() => ({}));
        throw new Error(data.error);
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let text = "";
      for (;;) {
        const { done, value } = await reader.read();
        if (run.current !== mine) return;
        if (done) {
          text += decoder.decode();
          if (run.current === mine) setReading(text);
          break;
        }
        text += decoder.decode(value, { stream: true });
        setReading(text);
      }
    } catch (err) {
      if (run.current !== mine) return;
      setError(err instanceof Error && err.message ? err.message : "The reading could not be completed. Try again.");
      setStage("confirm");
    } finally {
      if (run.current === mine) setStreaming(false);
    }
  }

  async function copyReading() {
    const cards = picks.map((p, i) => `${spread.positions[i].name}: ${cardLabel(p)}`).join("\n");
    try {
      const head = answer ? `${question}\n\n${answer}.` : question;
      const meterText = meters.length ? meters.map((line) => line.text).join("\n") : "";
      const body = [readingText, meterText, deeperText ?? ""].filter((part) => part.trim()).join("\n\n");
      await navigator.clipboard.writeText(`${head}\n\n${cards}\n\n${body}\n\nstarcoded.wtf`);
      setCopied(true);
    } catch {
      setError("The reading could not be copied. Select the text and copy it by hand.");
    }
  }

  // Cancel anything still in flight from the reading being left behind.
  function startOver() {
    run.current++;
    stream.current?.abort();
    stream.current = null;
    setStreaming(false);
    closeCamera();
  }

  function retake() {
    startOver();
    setStage("ask");
    setCapture(null);
    setPicks([]);
    setNotes("");
    openCamera();
  }

  function reset() {
    startOver();
    setStage("ask");
    setQuestion("");
    setCapture(null);
    setPicks([]);
    setNotes("");
    setReading("");
    setDeeperOpen(false);
    setCopied(false);
    setError("");
    setQr(null);
    window.scrollTo(0, 0);
  }

  const updatePick = (i: number, patch: Partial<Pick>) =>
    setPicks((prev) => prev.map((p, j) => (j === i ? { ...p, ...patch, lowConfidence: false } : p)));

  const canRead = question.trim().length > 0 && capture !== null;
  const allChosen = picks.length > 0 && picks.every((p) => p.card);
  const needsQuestion = question.trim().length === 0;
  const readBlocked =
    stage === "ask" && !canRead
      ? needsQuestion && capture === null
        ? "add a question, then add a photo or pick your cards."
        : needsQuestion
          ? "add a question to read these cards."
          : "add a photo, or pick your cards."
      : "";
  const interpretBlocked =
    needsQuestion || !allChosen
      ? needsQuestion && !allChosen
        ? "add a question and choose every card."
        : needsQuestion
          ? "add a question first."
          : "choose a card for every position."
      : "";

  const photos =
    capture &&
    (capture.mode === "cards" ? (
      <div className="thumbs">
        {(capture.thumbs ?? capture.photos.map((p) => p.dataUrl)).map((src, i) => (
          // eslint-disable-next-line @next/next/no-img-element
          <img key={i} src={src} alt={`card ${i + 1}, ${spread.positions[i]?.name}`} />
        ))}
      </div>
    ) : (
      // eslint-disable-next-line @next/next/no-img-element
      <img src={capture.photos[0].dataUrl} alt="your tarot spread" />
    ));

  // Webcam session status
  const done = shots.length;
  const finishing = camera === "cards" && done >= total;
  const position = spread.positions[Math.min(done, total - 1)];
  const holding = detect === "locking";
  const baseHint =
    camera !== "cards" ? (
      total === 1 ? "fit your card inside the outline." : "place each card inside its numbered outline."
    ) : (
      <>
        <strong>
          card {done + 1} of {total}: {position.name}.
        </strong>{" "}
        hold it inside the outline, the same way up as it sits on the table.
      </>
    );
  const cameraHint = finishing ? (
    <span className="dots">reading your cards</span>
  ) : detect === "checking" ? (
    <strong className="dots">checking the card</strong>
  ) : holding ? (
    <strong>hold still.</strong>
  ) : cameraNote ? (
    cameraNote
  ) : camera === "cards" && detect === "done" && done > 0 ? (
    <>
      <strong>got it.</strong> take that card away, then hold up card {done + 1}: {position.name}.
    </>
  ) : tip ? (
    <strong>{tip}</strong>
  ) : (
    baseHint
  );
  const traceable = !spread.slots.some((s) => s.sideways);

  return (
    <div className="shell">
      <header className="mast">
        <div className="top">
          <span className="wordmark">starcoded</span>
          {stage === "ask" && (
            <nav className="top-links" aria-label="on this page">
              <a className="link" href="#learn">
                learn the deck
              </a>
              <a className="link" href="#about">
                about
              </a>
            </nav>
          )}
          {stage !== "ask" && stage !== "identifying" && (
            <button className="link" onClick={reset}>
              new reading
            </button>
          )}
        </div>
        {(stage === "ask" || stage === "identifying") && (
          <p className="tagline">lay out your deck, snap a photo, get a reading.</p>
        )}
      </header>

      <main>
        {(stage === "ask" || stage === "identifying") && (
          <form
            className="ask stage"
            onSubmit={(e) => {
              e.preventDefault();
              if (canRead && stage === "ask") identify(capture);
            }}
          >
            <label className="sr" htmlFor="question">
              your question
            </label>
            <textarea
              id="question"
              className="question"
              placeholder={yesNo ? "ask a yes or no question." : "what do you want to know?"}
              value={question}
              maxLength={500}
              rows={3}
              onChange={(e) => {
                setQuestion(e.target.value);
                setQr(null);
              }}
            />

            <fieldset className="block">
              <legend>which spread did you lay out?</legend>
              {SPREADS.map((s) => (
                <label key={s.id} className="spread">
                  <input
                    type="radio"
                    name="spread"
                    value={s.id}
                    checked={spreadId === s.id}
                    onChange={() => chooseSpread(s.id)}
                  />
                  <span className="spread-name">{s.name}</span>
                  <span className="quiet">
                    {s.positions.length} {s.positions.length === 1 ? "card" : "cards"}
                  </span>
                </label>
              ))}
              <p className="quiet hint">lay it out as {spread.layout}.</p>
            </fieldset>

            <div className="block">
              <p className="legend">show me the cards</p>
              {capture ? (
                <figure className="photo">
                  {photos}
                  <div className="photo-links">
                    <button type="button" className="link" onClick={() => setCapture(null)}>
                      {capture.mode === "cards" ? "retake the cards" : "use a different photo"}
                    </button>
                    <button type="button" className="link" onClick={pickByHand}>
                      pick my cards instead
                    </button>
                  </div>
                </figure>
              ) : qr ? (
                <div className="handoff">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={qr} alt="QR code that opens this reading on your phone" />
                  <div>
                    <p>scan this with your phone camera.</p>
                    <p className="quiet">
                      starcoded opens with your question and spread filled in. photograph the spread from above and the
                      reading continues on your phone.
                    </p>
                    <button type="button" className="link" onClick={() => setQr(null)}>
                      go back
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="photo-actions">
                    <button type="button" className="ghost" onClick={openCamera}>
                      {isDesktop ? "use my webcam" : "take a photo"}
                    </button>
                    {isDesktop && (
                      <button type="button" className="ghost" onClick={showQr}>
                        continue on my phone
                      </button>
                    )}
                    <button type="button" className="ghost" onClick={() => fileInput.current?.click()}>
                      upload a photo
                    </button>
                    <button type="button" className={isDesktop ? "ghost" : "ghost wide"} onClick={pickByHand}>
                      pick my cards
                    </button>
                  </div>
                  <p className="quiet hint">
                    {isDesktop
                      ? total === 1
                        ? "with a webcam, you hold the card up and it is captured when it is steady. with your phone, you photograph it on the table."
                        : "with a webcam, you hold each card up in order and it is captured when it is steady. with your phone, you photograph the whole spread at once."
                      : "shoot from above."}
                  </p>
                  <p className="quiet hint">
                    tip: good light, cards flat and not overlapping, every card fully in frame.
                  </p>
                </>
              )}
              <p className="quiet hint">
                photos and questions are sent to an AI for the reading. starcoded does not save them.
              </p>
              <input ref={fileInput} type="file" accept="image/*" hidden onChange={onFile} />
            </div>

            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}

            <button
              className="primary"
              type="submit"
              disabled={!canRead || stage === "identifying"}
              aria-busy={stage === "identifying"}
              aria-describedby={readBlocked ? "read-hint" : undefined}
            >
              read my cards
            </button>
            {stage === "identifying" && <WaitSteps current={waitStep} live />}
            {readBlocked && (
              <p id="read-hint" className="quiet hint need">
                {readBlocked}
              </p>
            )}
          </form>
        )}

        {stage === "ask" && <Deck />}
        {stage === "ask" && <About />}

        {stage === "confirm" && (
          <section className="confirm stage">
            <h1 className="display">
              {capture ? "check the cards before i read them." : "choose the cards you drew."}
            </h1>
            {notes && <p className="note">{notes}</p>}
            {capture && <figure className="photo small">{photos}</figure>}
            <ol className="picks">
              {spread.positions.map((pos, i) => (
                <li key={pos.name} style={{ "--i": i } as React.CSSProperties}>
                  <label htmlFor={`card-${i}`} className="pos">
                    {pos.name}
                    {picks[i]?.lowConfidence && <span className="flag">not sure about this one</span>}
                  </label>
                  <select
                    id={`card-${i}`}
                    value={picks[i]?.card ?? ""}
                    onChange={(e) => updatePick(i, { card: e.target.value })}
                  >
                    <option value="">choose a card</option>
                    {CARDS.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                  <label className="rev">
                    <input
                      type="checkbox"
                      checked={picks[i]?.reversed ?? false}
                      onChange={(e) => updatePick(i, { reversed: e.target.checked })}
                    />
                    reversed
                  </label>
                </li>
              ))}
            </ol>
            {error && (
              <p className="error" role="alert">
                {error}
              </p>
            )}
            <button
              className="primary"
              onClick={interpret}
              disabled={!!interpretBlocked}
              aria-describedby={interpretBlocked ? "interpret-hint" : undefined}
            >
              interpret these cards
            </button>
            {interpretBlocked && (
              <p id="interpret-hint" className="quiet hint need">
                {interpretBlocked}
              </p>
            )}
            {capture ? (
              <button className="link below" onClick={retake}>
                {capture.mode === "cards" ? "retake the cards" : "retake the photo"}
              </button>
            ) : (
              <button
                className="link below"
                onClick={() => {
                  setStage("ask");
                  setError("");
                }}
              >
                {needsQuestion ? "back to your question" : "back"}
              </button>
            )}
          </section>
        )}

        {stage === "reading" && (
          <article className="reading stage">
            <h1 className="display asked">{question}</h1>
            {answer && <p className="verdict">{answer}.</p>}
            {capture?.thumbs && (
              <div className="reading-map">
                <SpreadMap slots={spread.slots} thumbs={capture.thumbs} reveal />
              </div>
            )}
            <div className="drawn">
              {picks.map((p, i) => {
                const card = getCard(p.card);
                return card ? (
                  <Learn
                    key={i}
                    index={i}
                    card={card}
                    reversed={p.reversed}
                    label={spread.positions[i].name}
                    thumb={capture?.thumbs?.[i]}
                  />
                ) : null;
              })}
              <p className="quiet hint">open a card to learn its symbols, astrology, and meanings.</p>
            </div>
            <div className="prose tldr" aria-live="polite" aria-busy={streaming && parsedReading.phase === "tldr"}>
              {readingText ? paragraphs(readingText) : <WaitSteps current={2} />}
            </div>
            {meters.length > 0 && (
              <pre className="meters" aria-label="topic meters">
                {meters.map((line) => (
                  <span className="meter-line" key={line.key}>
                    <span className="meter-main">
                      {line.label}
                      {"  "}
                      <span className="meter-bar">{line.bar}</span>
                      {"  "}
                      {line.score}
                    </span>
                    {line.note ? <span className="meter-note">{line.note}</span> : null}
                    {"\n"}
                  </span>
                ))}
              </pre>
            )}
            {deeperText && (
              <details
                className="deeper"
                open={deeperOpen}
                onToggle={(event) => setDeeperOpen(event.currentTarget.open)}
              >
                <summary>
                  go deeper
                  <span className="learn-mark" aria-hidden="true" />
                </summary>
                <div className="prose" aria-busy={streaming && parsedReading.phase === "deep"}>
                  {paragraphs(deeperText)}
                </div>
              </details>
            )}
            {!streaming && reading && (
              <div className="after">
                <p className="quiet fine">
                  a reading is a mirror for reflection. it does not replace medical, legal, or financial advice.
                </p>
                {error && (
                  <p className="error" role="alert">
                    {error}
                  </p>
                )}
                <div className="after-actions">
                  <button className="ghost" onClick={copyReading}>
                    {copied ? "copied" : "copy this reading"}
                  </button>
                  <button className="primary" onClick={reset}>
                    ask another question
                  </button>
                </div>
              </div>
            )}
          </article>
        )}
      </main>

      {camera && (
        <div className="camera" role="dialog" aria-modal="true" aria-label="camera">
          <div className={camera === "cards" ? "camera-body has-side" : "camera-body"}>
            <div className="camera-stage">
              <div className="camera-frame" style={{ "--ar": videoRatio } as React.CSSProperties}>
                <video
                  ref={video}
                  autoPlay
                  playsInline
                  muted
                  onLoadedMetadata={(e) => {
                    const v = e.currentTarget;
                    if (v.videoWidth && v.videoHeight) setVideoRatio(v.videoWidth / v.videoHeight);
                  }}
                />
                {camera === "cards" ? (
                  !finishing && <Guide slots={ONE_SLOT} state={detect} numbers={false} />
                ) : (
                  <Guide
                    slots={spread.slots}
                    state={traceable && auto && detect !== "checking" ? detect : undefined}
                    filled={filled}
                  />
                )}
                {flash > 0 && <div key={flash} className="flash" />}
                <div className="camera-tools">
                  {torch !== "none" && (
                    <button type="button" className="tool" aria-pressed={torch === "on"} onClick={toggleTorch}>
                      {torch === "on" ? "flash on" : "flash off"}
                    </button>
                  )}
                  {camera === "spread" && traceable && (
                    <button type="button" className="tool" aria-pressed={auto} onClick={() => setAuto(!auto)}>
                      {auto ? "auto capture on" : "auto capture off"}
                    </button>
                  )}
                </div>
              </div>
            </div>

            {camera === "cards" && (
              <aside className="camera-side">
                <SpreadMap
                  slots={spread.slots}
                  thumbs={shots.map((s) => s.thumb)}
                  current={finishing ? undefined : done}
                  hidden={flyer?.index}
                />
                <ol className="camera-list" aria-live="polite">
                  {spread.positions.map((pos, i) => {
                    const shot = shots[i];
                    return (
                      <li key={pos.name} className={i === done ? "is-current" : undefined}>
                        <span className="quiet">
                          {i + 1}. {pos.name}
                        </span>
                        {shot &&
                          (shot.status === "pending" ? (
                            <span className="quiet dots">recognizing</span>
                          ) : shot.status === "done" ? (
                            <span className="found">{cardLabel(shot.pick)}</span>
                          ) : (
                            <span className="quiet">could not read it</span>
                          ))}
                      </li>
                    );
                  })}
                </ol>
                <label className="auto">
                  <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
                  capture automatically
                </label>
              </aside>
            )}
          </div>

          <p className="camera-hint" aria-live="polite">
            {cameraHint}
            {torch === "on" && !holding && (
              <span className="quiet"> if you see glare on the cards, tilt the phone or turn the flash off.</span>
            )}
          </p>
          <div className="camera-actions">
            {camera === "cards" && done > 0 && !finishing ? (
              <button className="ghost" onClick={redoLast}>
                redo card {done}
              </button>
            ) : (
              <button className="ghost" onClick={closeCamera}>
                cancel
              </button>
            )}
            <button className="primary" onClick={takeShot} disabled={finishing}>
              {camera === "cards" ? (finishing ? "all cards captured" : `capture card ${done + 1} now`) : "take photo"}
            </button>
          </div>

          {flyer && (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              ref={flyerEl}
              className="flyer"
              src={flyer.src}
              alt=""
              style={{ left: flyer.to.left, top: flyer.to.top, width: flyer.to.width, height: flyer.to.height }}
            />
          )}
        </div>
      )}
    </div>
  );
}
