import { useCallback, useEffect, useRef, useState } from "react";

// ─── Types ────────────────────────────────────────────────────────────────────
type RiskMode = "Low" | "Medium" | "High";

interface HistoryEntry {
  multiplier: number;
  bet: number;
  profit: number;
  id: number;
}

interface ActiveBall {
  id: number;
  waypoints: { x: number; y: number }[];
  waypointIndex: number;
  x: number;
  y: number;
  vy: number;
  done: boolean;
  landedSlot: number;
  bet: number;
  color: string;
  progress: number; // 0..1 between waypoints
}

// ─── Constants ────────────────────────────────────────────────────────────────
const ROWS = 12;
const PEG_RADIUS = 5;
const BALL_RADIUS = 8;
const BOARD_PADDING = 40;

const MULTIPLIERS: Record<RiskMode, number[]> = {
  Low: [0.5, 1, 1.5, 2, 3, 5, 3, 2, 1.5, 1, 0.5],
  Medium: [0.2, 0.5, 1, 2, 5, 10, 5, 2, 1, 0.5, 0.2],
  High: [0.2, 0.2, 0.5, 1, 5, 50, 100, 50, 5, 1, 0.5, 0.2, 0.2],
};

const BALL_COLORS = ["#FF3BD4", "#33E6FF", "#FFD24A", "#17F3A4", "#B84CFF"];

function getSlotColor(multiplier: number): string {
  if (multiplier >= 50) return "#23F2A6";
  if (multiplier >= 10) return "#17D68A";
  if (multiplier >= 5) return "#17D68A";
  if (multiplier >= 2) return "#FFD24A";
  if (multiplier >= 1) return "#FFB24A";
  return "#FF3A3A";
}

// ─── Simple PRNG (xoshiro-style seeded from string) ───────────────────────────
function hashStr(s: string): number {
  let h = 5381;
  for (let i = 0; i < s.length; i++) {
    h = ((h << 5) + h + s.charCodeAt(i)) & 0xffffffff;
  }
  return h >>> 0;
}

function makePRNG(seed: string) {
  let state = hashStr(seed);
  return {
    next(): number {
      state ^= state << 13;
      state ^= state >> 17;
      state ^= state << 5;
      state = state >>> 0;
      return state / 0xffffffff;
    },
  };
}

// ─── Audio helpers ─────────────────────────────────────────────────────────
let audioCtx: AudioContext | null = null;
function getAudioCtx(): AudioContext {
  if (!audioCtx) audioCtx = new AudioContext();
  return audioCtx;
}

function playTick() {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(900, ctx.currentTime);
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.04);
    osc.start();
    osc.stop(ctx.currentTime + 0.04);
  } catch (_) {
    /* ignore */
  }
}

function playChime() {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(440, ctx.currentTime);
    osc.frequency.linearRampToValueAtTime(880, ctx.currentTime + 0.3);
    gain.gain.setValueAtTime(0.2, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch (_) {
    /* ignore */
  }
}

function playThud() {
  try {
    const ctx = getAudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.setValueAtTime(120, ctx.currentTime);
    osc.frequency.exponentialRampToValueAtTime(60, ctx.currentTime + 0.1);
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.12);
    osc.start();
    osc.stop(ctx.currentTime + 0.12);
  } catch (_) {
    /* ignore */
  }
}

// ─── Peg layout helper ────────────────────────────────────────────────────────
function computePegs(canvasWidth: number, canvasHeight: number, rows: number) {
  const pegs: { x: number; y: number; row: number; col: number }[] = [];
  const usableWidth = canvasWidth - BOARD_PADDING * 2;
  const usableHeight = canvasHeight - BOARD_PADDING * 2;
  const rowSpacing = usableHeight / (rows + 1);

  for (let row = 0; row < rows; row++) {
    const pegsInRow = row + 3;
    const rowWidth = usableWidth * ((row + 2) / (rows + 2));
    const xStart = (canvasWidth - rowWidth) / 2;
    const spacing = rowWidth / (pegsInRow - 1);
    const y = BOARD_PADDING + rowSpacing * (row + 1);

    for (let col = 0; col < pegsInRow; col++) {
      pegs.push({ x: xStart + col * spacing, y, row, col });
    }
  }
  return pegs;
}

// ─── Ball path computation ────────────────────────────────────────────────────
function computeBallPath(
  canvasWidth: number,
  canvasHeight: number,
  rows: number,
  rng: { next: () => number },
  multipliers: number[],
): { waypoints: { x: number; y: number }[]; slotIndex: number } {
  const usableWidth = canvasWidth - BOARD_PADDING * 2;
  const usableHeight = canvasHeight - BOARD_PADDING * 2;
  const rowSpacing = usableHeight / (rows + 1);

  const waypoints: { x: number; y: number }[] = [];
  waypoints.push({ x: canvasWidth / 2, y: BOARD_PADDING });

  let position = 0; // slot index offset from left (0 = leftmost)

  for (let row = 0; row < rows; row++) {
    const pegsInRow = row + 3;
    const rowWidth = usableWidth * ((row + 2) / (rows + 2));
    const xStart = (canvasWidth - rowWidth) / 2;
    const spacing = rowWidth / (pegsInRow - 1);
    const y = BOARD_PADDING + rowSpacing * (row + 1);

    // which peg does the ball hit?
    const pegCol = Math.min(position, pegsInRow - 1);
    const pegX = xStart + pegCol * spacing;

    waypoints.push({ x: pegX, y });

    // deflect left (0) or right (1)
    const dir = rng.next() < 0.5 ? 0 : 1;
    position = pegCol + dir;
  }

  // compute slot positions
  const slotCount = multipliers.length;
  const slotWidth = usableWidth / slotCount;
  const slotXStart = BOARD_PADDING;
  const slotY = canvasHeight - BOARD_PADDING / 2;

  // clamp position to valid slot
  const slotIndex = Math.max(0, Math.min(position, slotCount - 1));
  const slotCenterX = slotXStart + slotIndex * slotWidth + slotWidth / 2;

  waypoints.push({ x: slotCenterX, y: slotY });

  return { waypoints, slotIndex };
}

// ─── Main Component ───────────────────────────────────────────────────────────
export default function PlinkoGame() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const ballsRef = useRef<ActiveBall[]>([]);
  const flashRef = useRef<Record<number, number>>({}); // slotIndex → flash intensity 0-1
  const animFrameRef = useRef<number>(0);
  const ballIdRef = useRef(0);
  const historyIdRef = useRef(0);

  const [balance, setBalance] = useState(1000);
  const [bet, setBet] = useState(10);
  const [riskMode, setRiskMode] = useState<RiskMode>("Low");
  const [numBalls, setNumBalls] = useState(1);
  const [history, setHistory] = useState<HistoryEntry[]>([]);
  const [totalProfit, setTotalProfit] = useState(0);
  const [autoMode, setAutoMode] = useState(false);
  const [autoCount, setAutoCount] = useState(10);
  const autoRemainingRef = useRef(0);
  const autoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // provably fair
  const [clientSeed, setClientSeed] = useState(() =>
    Math.random().toString(36).slice(2, 10),
  );
  const [serverSeed] = useState(() =>
    Array.from({ length: 32 }, () =>
      Math.floor(Math.random() * 256)
        .toString(16)
        .padStart(2, "0"),
    ).join(""),
  );
  const [nonce, setNonce] = useState(0);
  const [showVerify, setShowVerify] = useState(false);
  const [showServerSeed, setShowServerSeed] = useState(false);
  const [provablyOpen, setProvablyOpen] = useState(false);

  const multipliers = MULTIPLIERS[riskMode];

  // Balance ref to avoid stale closures in animation loop
  const balanceRef = useRef(balance);
  const betRef = useRef(bet);
  const riskRef = useRef(riskMode);
  const nonceRef = useRef(nonce);
  balanceRef.current = balance;
  betRef.current = bet;
  riskRef.current = riskMode;
  nonceRef.current = nonce;

  // ─── Canvas dimensions ─────────────────────────────────────────────────────
  const [canvasSize, setCanvasSize] = useState({ w: 500, h: 520 });
  const boardRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const update = () => {
      if (boardRef.current) {
        const w = boardRef.current.clientWidth;
        setCanvasSize({
          w: Math.max(300, w),
          h: Math.max(400, Math.round(w * 1.0)),
        });
      }
    };
    update();
    const ro = new ResizeObserver(update);
    if (boardRef.current) ro.observe(boardRef.current);
    return () => ro.disconnect();
  }, []);

  // ─── Drop ball ─────────────────────────────────────────────────────────────
  const dropBall = useCallback(() => {
    const currentBet = betRef.current;
    const currentBalance = balanceRef.current;
    if (currentBet <= 0 || currentBet > currentBalance) return;

    const currentRisk = riskRef.current;
    const currentNonce = nonceRef.current;
    const mults = MULTIPLIERS[currentRisk];
    const cw = canvasRef.current?.width ?? canvasSize.w;
    const ch = canvasRef.current?.height ?? canvasSize.h;

    const seedStr = `${serverSeed}${clientSeed}${currentNonce}`;
    const rng = makePRNG(seedStr);

    const { waypoints, slotIndex } = computeBallPath(cw, ch, ROWS, rng, mults);
    const colorIndex = ballsRef.current.length % BALL_COLORS.length;

    const ball: ActiveBall = {
      id: ballIdRef.current++,
      waypoints,
      waypointIndex: 0,
      x: waypoints[0].x,
      y: waypoints[0].y,
      vy: 0,
      done: false,
      landedSlot: slotIndex,
      bet: currentBet,
      color: BALL_COLORS[colorIndex],
      progress: 0,
    };

    ballsRef.current.push(ball);

    setBalance((b) => b - currentBet);
    setNonce((n) => n + 1);
  }, [clientSeed, serverSeed, canvasSize]);

  const dropMultiple = useCallback(() => {
    for (let i = 0; i < numBalls; i++) {
      setTimeout(() => dropBall(), i * 120);
    }
  }, [numBalls, dropBall]);

  // Auto drop
  useEffect(() => {
    if (autoMode && autoRemainingRef.current > 0) {
      autoTimerRef.current = setTimeout(() => {
        if (autoRemainingRef.current > 0 && autoMode) {
          dropMultiple();
          autoRemainingRef.current -= 1;
        }
      }, 800);
    }
    return () => {
      if (autoTimerRef.current) clearTimeout(autoTimerRef.current);
    };
  });

  const startAuto = () => {
    autoRemainingRef.current = autoCount;
    setAutoMode(true);
  };
  const stopAuto = () => {
    setAutoMode(false);
    autoRemainingRef.current = 0;
  };

  // ─── Animation loop ────────────────────────────────────────────────────────
  // biome-ignore lint/correctness/useExhaustiveDependencies: animation loop intentionally only re-runs on canvas size change
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let running = true;
    const SPEED = 0.045; // progress per frame between waypoints

    const animate = () => {
      if (!running) return;
      animFrameRef.current = requestAnimationFrame(animate);

      const cw = canvas.width;
      const ch = canvas.height;
      const currentMultipliers = MULTIPLIERS[riskRef.current];

      // Clear
      ctx.clearRect(0, 0, cw, ch);

      // Background
      const bg = ctx.createLinearGradient(0, 0, 0, ch);
      bg.addColorStop(0, "#050A16");
      bg.addColorStop(1, "#071126");
      ctx.fillStyle = bg;
      ctx.fillRect(0, 0, cw, ch);

      // Compute pegs
      const pegs = computePegs(cw, ch, ROWS);

      // Decay flashes
      for (const key of Object.keys(flashRef.current)) {
        const k = Number(key);
        flashRef.current[k] = Math.max(0, flashRef.current[k] - 0.03);
      }

      // Draw pegs
      for (const peg of pegs) {
        ctx.save();
        ctx.shadowColor = "#33E6FF";
        ctx.shadowBlur = 12;
        ctx.beginPath();
        ctx.arc(peg.x, peg.y, PEG_RADIUS, 0, Math.PI * 2);
        ctx.fillStyle = "#33E6FF";
        ctx.fill();
        ctx.restore();
      }

      // Draw slot indicators (glow lines at bottom)
      const usableWidth = cw - BOARD_PADDING * 2;
      const slotCount = currentMultipliers.length;
      const slotWidth = usableWidth / slotCount;
      for (let i = 0; i < slotCount; i++) {
        const sx = BOARD_PADDING + i * slotWidth;
        const sy = ch - BOARD_PADDING;
        const flash = flashRef.current[i] ?? 0;
        const color = getSlotColor(currentMultipliers[i]);
        ctx.save();
        ctx.shadowColor = color;
        ctx.shadowBlur = 8 + flash * 20;
        ctx.strokeStyle = color;
        ctx.lineWidth = 2 + flash * 3;
        ctx.globalAlpha = 0.5 + flash * 0.5;
        ctx.strokeRect(sx + 2, sy - 4, slotWidth - 4, 8);
        ctx.restore();
      }

      // Update & draw balls
      const completedBalls: ActiveBall[] = [];

      for (const ball of ballsRef.current) {
        if (ball.done) continue;

        ball.progress += SPEED;
        if (ball.progress >= 1) {
          ball.progress = 0;
          ball.waypointIndex++;

          if (ball.waypointIndex < ball.waypoints.length - 1) {
            playTick();
          }

          if (ball.waypointIndex >= ball.waypoints.length - 1) {
            ball.done = true;
            ball.x = ball.waypoints[ball.waypoints.length - 1].x;
            ball.y = ball.waypoints[ball.waypoints.length - 1].y;
            completedBalls.push(ball);
            continue;
          }
        }

        const wpA = ball.waypoints[ball.waypointIndex];
        const wpB =
          ball.waypoints[
            Math.min(ball.waypointIndex + 1, ball.waypoints.length - 1)
          ];
        const t = ball.progress;
        // ease in-out
        const ease = t < 0.5 ? 2 * t * t : -1 + (4 - 2 * t) * t;
        ball.x = wpA.x + (wpB.x - wpA.x) * ease;
        ball.y = wpA.y + (wpB.y - wpA.y) * ease;

        // Draw ball
        ctx.save();
        ctx.shadowColor = ball.color;
        ctx.shadowBlur = 16;
        ctx.beginPath();
        ctx.arc(ball.x, ball.y, BALL_RADIUS, 0, Math.PI * 2);
        const grad = ctx.createRadialGradient(
          ball.x - 2,
          ball.y - 2,
          1,
          ball.x,
          ball.y,
          BALL_RADIUS,
        );
        grad.addColorStop(0, "#fff");
        grad.addColorStop(0.4, ball.color);
        grad.addColorStop(1, `${ball.color}88`);
        ctx.fillStyle = grad;
        ctx.fill();
        ctx.restore();
      }

      // Handle completed balls
      for (const ball of completedBalls) {
        const mult = currentMultipliers[ball.landedSlot] ?? 1;
        const winnings = ball.bet * mult;
        const profit = winnings - ball.bet;

        flashRef.current[ball.landedSlot] = 1;
        playThud();
        if (mult >= 5) playChime();

        setBalance((b) => b + winnings);
        setTotalProfit((p) => p + profit);
        setHistory((h) => [
          {
            multiplier: mult,
            bet: ball.bet,
            profit,
            id: historyIdRef.current++,
          },
          ...h.slice(0, 9),
        ]);
      }

      // Remove done balls
      ballsRef.current = ballsRef.current.filter((b) => !b.done);
    };

    animate();
    return () => {
      running = false;
      cancelAnimationFrame(animFrameRef.current);
    };
  }, [canvasSize]);

  // ─── Bet helpers ───────────────────────────────────────────────────────────
  const setBetSafe = (v: number) => {
    const clamped = Math.max(1, Math.min(v, balance));
    setBet(Math.round(clamped));
  };

  // ─── Hashed server seed display ───────────────────────────────────────────
  const hashedServerSeed = serverSeed
    .split("")
    .map((c, i) => String.fromCharCode(((c.charCodeAt(0) + i * 7) % 26) + 97))
    .join("");

  // ─── Render ────────────────────────────────────────────────────────────────
  return (
    <div
      className="min-h-screen text-white"
      style={{
        background: "linear-gradient(180deg, #050A16 0%, #071126 100%)",
        fontFamily: "Inter, system-ui, sans-serif",
      }}
    >
      {/* Header */}
      <header
        className="flex items-center justify-between px-4 md:px-8 py-4"
        style={{ borderBottom: "1px solid #1C2C55" }}
      >
        <div className="flex items-center gap-3">
          <span
            className="text-2xl font-bold tracking-widest uppercase"
            style={{ color: "#33E6FF", textShadow: "0 0 20px #33E6FF88" }}
          >
            PLINKO
          </span>
          <span
            className="text-xs font-bold px-2 py-0.5 rounded-full uppercase"
            style={{
              background: "#B84CFF22",
              border: "1px solid #B84CFF",
              color: "#B84CFF",
            }}
          >
            NEO
          </span>
        </div>
        <div className="flex items-center gap-4">
          <div className="text-right">
            <div className="text-xs" style={{ color: "#8FA3C7" }}>
              Balance
            </div>
            <div className="font-bold text-lg" style={{ color: "#EAF2FF" }}>
              {balance.toFixed(2)}
              <span className="text-xs ml-1" style={{ color: "#8FA3C7" }}>
                coins
              </span>
            </div>
          </div>
          <div
            className="text-right px-3 py-1 rounded-lg"
            style={{
              background: totalProfit >= 0 ? "#17F3A422" : "#FF3A3A22",
              border: `1px solid ${totalProfit >= 0 ? "#17F3A4" : "#FF3A3A"}`,
            }}
          >
            <div className="text-xs" style={{ color: "#8FA3C7" }}>
              P/L
            </div>
            <div
              className="font-bold"
              style={{ color: totalProfit >= 0 ? "#17F3A4" : "#FF3A3A" }}
            >
              {totalProfit >= 0 ? "+" : ""}
              {totalProfit.toFixed(2)}
            </div>
          </div>
        </div>
      </header>

      {/* Main content */}
      <main className="max-w-6xl mx-auto px-2 md:px-6 py-4 flex flex-col lg:flex-row gap-4">
        {/* Board card */}
        <div
          ref={boardRef}
          className="flex-1 rounded-2xl overflow-hidden"
          style={{
            background: "#0B1630",
            border: "1px solid #1C2C55",
            minWidth: 0,
          }}
        >
          <canvas
            ref={canvasRef}
            width={canvasSize.w}
            height={canvasSize.h}
            style={{ display: "block", width: "100%", height: "auto" }}
          />
          {/* Multiplier slots */}
          <div className="flex px-2 pb-3 gap-0.5">
            {multipliers.map((m, i) => (
              <div
                // biome-ignore lint/suspicious/noArrayIndexKey: static list
                key={`${m}-${i}`}
                className="flex-1 rounded py-2 text-center text-xs font-bold"
                style={{
                  background: `${getSlotColor(m)}22`,
                  border: `1px solid ${getSlotColor(m)}`,
                  color: getSlotColor(m),
                  boxShadow: `0 0 8px ${getSlotColor(m)}66`,
                  fontSize: multipliers.length > 11 ? "9px" : "11px",
                }}
              >
                {m}x
              </div>
            ))}
          </div>
        </div>

        {/* Controls card */}
        <div
          className="lg:w-72 rounded-2xl p-4 flex flex-col gap-4"
          style={{ background: "#0B1630", border: "1px solid #1C2C55" }}
        >
          <div
            className="text-xs font-bold uppercase tracking-widest"
            style={{ color: "#8FA3C7" }}
          >
            Bet Controls
          </div>

          {/* Bet amount */}
          <div>
            <span className="text-xs mb-1 block" style={{ color: "#8FA3C7" }}>
              Bet Amount
            </span>
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={() => setBetSafe(bet - 1)}
                className="w-8 h-8 rounded font-bold text-lg flex items-center justify-center"
                style={{ background: "#1C2C55", color: "#33E6FF" }}
              >
                -
              </button>
              <input
                type="number"
                value={bet}
                onChange={(e) => setBetSafe(Number(e.target.value))}
                className="flex-1 text-center rounded py-1 font-bold text-sm"
                style={{
                  background: "#071126",
                  border: "1px solid #1C2C55",
                  color: "#EAF2FF",
                }}
                min={1}
              />
              <button
                type="button"
                onClick={() => setBetSafe(bet + 1)}
                className="w-8 h-8 rounded font-bold text-lg flex items-center justify-center"
                style={{ background: "#1C2C55", color: "#33E6FF" }}
              >
                +
              </button>
            </div>
            <div className="flex gap-1 mt-1">
              {(["Min", "½", "2x", "Max"] as const).map((label) => (
                <button
                  type="button"
                  key={label}
                  onClick={() => {
                    if (label === "Min") setBetSafe(1);
                    else if (label === "½")
                      setBetSafe(Math.max(1, Math.floor(bet / 2)));
                    else if (label === "2x") setBetSafe(bet * 2);
                    else setBetSafe(balance);
                  }}
                  className="flex-1 py-1 rounded text-xs font-bold"
                  style={{ background: "#1C2C55", color: "#8FA3C7" }}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Risk mode */}
          <div>
            <span className="text-xs mb-1 block" style={{ color: "#8FA3C7" }}>
              Risk Mode
            </span>
            <div
              className="flex rounded overflow-hidden"
              style={{ border: "1px solid #1C2C55" }}
            >
              {(["Low", "Medium", "High"] as RiskMode[]).map((mode) => (
                <button
                  type="button"
                  key={mode}
                  onClick={() => setRiskMode(mode)}
                  className="flex-1 py-1.5 text-xs font-bold transition-all"
                  style={{
                    background: riskMode === mode ? "#33E6FF22" : "#071126",
                    color: riskMode === mode ? "#33E6FF" : "#8FA3C7",
                    boxShadow:
                      riskMode === mode ? "0 0 12px #33E6FF44" : "none",
                    border:
                      riskMode === mode
                        ? "1px solid #33E6FF"
                        : "1px solid transparent",
                  }}
                >
                  {mode}
                </button>
              ))}
            </div>
          </div>

          {/* Number of balls */}
          <div>
            <span className="text-xs mb-1 block" style={{ color: "#8FA3C7" }}>
              Balls per Drop
            </span>
            <div className="flex gap-1">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  type="button"
                  key={n}
                  onClick={() => setNumBalls(n)}
                  className="flex-1 py-1.5 rounded text-sm font-bold"
                  style={{
                    background: numBalls === n ? "#FF3BD422" : "#1C2C55",
                    color: numBalls === n ? "#FF3BD4" : "#8FA3C7",
                    border: `1px solid ${numBalls === n ? "#FF3BD4" : "transparent"}`,
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
          </div>

          {/* Manual / Auto toggle */}
          <div
            className="flex rounded overflow-hidden"
            style={{ border: "1px solid #1C2C55" }}
          >
            <button
              type="button"
              onClick={stopAuto}
              className="flex-1 py-1.5 text-xs font-bold"
              style={{
                background: !autoMode ? "#33E6FF22" : "#071126",
                color: !autoMode ? "#33E6FF" : "#8FA3C7",
              }}
            >
              Manual
            </button>
            <button
              type="button"
              onClick={() => setAutoMode(true)}
              className="flex-1 py-1.5 text-xs font-bold"
              style={{
                background: autoMode ? "#33E6FF22" : "#071126",
                color: autoMode ? "#33E6FF" : "#8FA3C7",
              }}
            >
              Auto
            </button>
          </div>

          {autoMode && (
            <div>
              <span className="text-xs mb-1 block" style={{ color: "#8FA3C7" }}>
                Auto Drops
              </span>
              <input
                type="number"
                value={autoCount}
                onChange={(e) =>
                  setAutoCount(
                    Math.max(1, Math.min(100, Number(e.target.value))),
                  )
                }
                className="w-full text-center rounded py-1 text-sm font-bold"
                style={{
                  background: "#071126",
                  border: "1px solid #1C2C55",
                  color: "#EAF2FF",
                }}
                min={1}
                max={100}
              />
            </div>
          )}

          {/* Drop ball button */}
          <button
            type="button"
            onClick={() => {
              if (autoMode) {
                startAuto();
              } else {
                dropMultiple();
              }
            }}
            disabled={bet > balance || balance <= 0}
            className="w-full py-3 rounded-xl font-bold text-sm uppercase tracking-widest transition-all"
            style={{
              background:
                bet > balance
                  ? "#1C2C55"
                  : "linear-gradient(135deg, #17F3A4, #0DD68A)",
              color: bet > balance ? "#8FA3C7" : "#06121E",
              boxShadow:
                bet > balance
                  ? "none"
                  : "0 0 20px #17F3A466, 0 4px 12px #17F3A444",
            }}
          >
            {autoMode
              ? `Start Auto (${autoCount}x)`
              : `Drop Ball${numBalls > 1 ? `s (${numBalls})` : ""}`}
          </button>

          {autoMode && (
            <button
              type="button"
              onClick={stopAuto}
              className="w-full py-2 rounded-xl font-bold text-sm uppercase tracking-widest"
              style={{
                background: "#FF3A3A22",
                color: "#FF3A3A",
                border: "1px solid #FF3A3A",
              }}
            >
              Stop Auto
            </button>
          )}

          {/* Balance info */}
          <div className="pt-2" style={{ borderTop: "1px solid #1C2C55" }}>
            <div className="flex justify-between text-xs">
              <span style={{ color: "#8FA3C7" }}>Balance</span>
              <span style={{ color: "#EAF2FF" }}>
                {balance.toFixed(2)} coins
              </span>
            </div>
          </div>
        </div>
      </main>

      {/* History */}
      <div className="max-w-6xl mx-auto px-2 md:px-6 pb-4">
        <div
          className="rounded-2xl p-4"
          style={{ background: "#0B1630", border: "1px solid #1C2C55" }}
        >
          <div
            className="text-xs font-bold uppercase tracking-widest mb-3"
            style={{ color: "#8FA3C7" }}
          >
            Recent Drops
          </div>
          {history.length === 0 ? (
            <div
              className="text-center py-4 text-sm"
              style={{ color: "#8FA3C755" }}
            >
              No drops yet
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr style={{ color: "#8FA3C7" }}>
                    <th className="text-left py-1 text-xs">Multiplier</th>
                    <th className="text-right py-1 text-xs">Bet</th>
                    <th className="text-right py-1 text-xs">Profit/Loss</th>
                  </tr>
                </thead>
                <tbody>
                  {history.map((entry) => (
                    <tr
                      key={entry.id}
                      style={{ borderTop: "1px solid #1C2C5533" }}
                    >
                      <td className="py-1.5">
                        <span
                          className="px-2 py-0.5 rounded text-xs font-bold"
                          style={{
                            background: `${getSlotColor(entry.multiplier)}22`,
                            color: getSlotColor(entry.multiplier),
                          }}
                        >
                          {entry.multiplier}x
                        </span>
                      </td>
                      <td
                        className="text-right py-1.5"
                        style={{ color: "#EAF2FF" }}
                      >
                        {entry.bet}
                      </td>
                      <td
                        className="text-right py-1.5 font-bold"
                        style={{
                          color: entry.profit >= 0 ? "#17F3A4" : "#FF3A3A",
                        }}
                      >
                        {entry.profit >= 0 ? "+" : ""}
                        {entry.profit.toFixed(2)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      {/* Provably Fair */}
      <div className="max-w-6xl mx-auto px-2 md:px-6 pb-8">
        <div
          className="rounded-2xl overflow-hidden"
          style={{ background: "#0B1630", border: "1px solid #1C2C55" }}
        >
          <button
            type="button"
            className="w-full flex items-center justify-between px-4 py-3 text-xs font-bold uppercase tracking-widest"
            style={{ color: "#8FA3C7" }}
            onClick={() => setProvablyOpen((o) => !o)}
          >
            <span>Provably Fair</span>
            <span style={{ color: "#33E6FF" }}>{provablyOpen ? "▲" : "▼"}</span>
          </button>

          {provablyOpen && (
            <div className="px-4 pb-4 flex flex-col gap-3">
              <div>
                <span
                  className="text-xs mb-1 block"
                  style={{ color: "#8FA3C7" }}
                >
                  Client Seed
                </span>
                <input
                  value={clientSeed}
                  onChange={(e) => setClientSeed(e.target.value)}
                  className="w-full rounded px-3 py-1.5 text-xs font-mono"
                  style={{
                    background: "#071126",
                    border: "1px solid #1C2C55",
                    color: "#EAF2FF",
                  }}
                />
              </div>
              <div>
                <span
                  className="text-xs mb-1 block"
                  style={{ color: "#8FA3C7" }}
                >
                  Server Seed (hashed)
                </span>
                <div className="flex gap-2">
                  <input
                    readOnly
                    value={showServerSeed ? serverSeed : hashedServerSeed}
                    className="flex-1 rounded px-3 py-1.5 text-xs font-mono"
                    style={{
                      background: "#071126",
                      border: "1px solid #1C2C55",
                      color: "#8FA3C7",
                    }}
                  />
                  <button
                    type="button"
                    onClick={() => setShowServerSeed((s) => !s)}
                    className="px-3 py-1.5 rounded text-xs font-bold"
                    style={{ background: "#1C2C55", color: "#33E6FF" }}
                  >
                    {showServerSeed ? "Hide" : "Reveal"}
                  </button>
                </div>
              </div>
              <div className="flex items-center gap-4">
                <div>
                  <span
                    className="text-xs mb-1 block"
                    style={{ color: "#8FA3C7" }}
                  >
                    Nonce
                  </span>
                  <div
                    className="font-mono text-sm"
                    style={{ color: "#EAF2FF" }}
                  >
                    {nonce}
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setShowVerify((v) => !v)}
                  className="px-4 py-2 rounded-lg text-xs font-bold uppercase"
                  style={{
                    background: "#33E6FF22",
                    border: "1px solid #33E6FF",
                    color: "#33E6FF",
                    boxShadow: "0 0 10px #33E6FF44",
                  }}
                >
                  Verify
                </button>
              </div>
              {showVerify && (
                <div
                  className="rounded-xl p-3 text-xs font-mono"
                  style={{
                    background: "#071126",
                    border: "1px solid #1C2C55",
                    color: "#8FA3C7",
                    lineHeight: 1.7,
                  }}
                >
                  <div style={{ color: "#33E6FF", marginBottom: 4 }}>
                    How results are computed:
                  </div>
                  <div>Seed = serverSeed + clientSeed + nonce</div>
                  <div>PRNG = xorshift seeded by hash(Seed)</div>
                  <div>Path = for each of {ROWS} rows:</div>
                  <div>
                    &nbsp;&nbsp;direction = PRNG.next() &lt; 0.5 ? LEFT : RIGHT
                  </div>
                  <div>Slot = final column after all deflections</div>
                  <div style={{ marginTop: 8, color: "#FFD24A" }}>
                    Current: serverSeed="{serverSeed.slice(0, 8)}..."
                  </div>
                  <div style={{ color: "#FFD24A" }}>
                    clientSeed="{clientSeed}" nonce={nonce}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
