# Plinko Casino Game

## Current State
New project with no existing application logic.

## Requested Changes (Diff)

### Add
- Full Plinko game as a single React component (TypeScript + Tailwind CSS)
- Canvas-based physics simulation with useRef/useEffect
- Peg grid: 12+ rows, triangle arrangement
- Ball physics: smooth animation, random left/right bounce at each peg
- Multiplier slots at the bottom, values change per risk mode:
  - Low: 0.5, 1, 1.5, 2, 3, 5, 3, 2, 1.5, 1, 0.5
  - Medium: 0.2, 0.5, 1, 2, 5, 10, 5, 2, 1, 0.5, 0.2
  - High: 0.2, 0.2, 0.5, 1, 5, 50, 100, 50, 5, 1, 0.5, 0.2, 0.2
- Neon glow visual style (dark background, neon pegs, colored slots)
- Balance system: start 1000 coins, deduct bet on drop, add winnings on land
- Bet amount input with +/-, Min/Half/2x/Max quick buttons
- Risk mode selector: Low / Medium / High
- Drop Ball button (drop up to 5 balls at once)
- Auto Drop toggle with configurable count
- Sound effects via Web Audio API: peg tick, win chime, landing thud
- History panel: last 10 drops (multiplier, bet, profit/loss)
- Total profit/loss tracker
- Slot highlight/flash animation when ball lands
- Provably fair system: client seed input, hashed server seed display, nonce counter, Verify button

### Modify
- Nothing (new project)

### Remove
- Nothing

## Implementation Plan
1. Create single-file React component `PlinkoGame.tsx` with all game logic
2. Canvas rendering: peg positions computed from rows, ball animation loop via requestAnimationFrame
3. Physics: ball moves down, detects peg collisions, deflects left/right randomly, lands in slot
4. Multiplier configuration object keyed by risk mode
5. Balance state management: deduct on drop, add winnings on land
6. Controls panel: bet input, risk selector, drop/auto-drop buttons
7. Web Audio API sound synthesis for tick, chime, thud
8. History array (last 10), total profit/loss derived from history
9. Provably fair: SHA-256 hash of server seed + client seed + nonce to determine ball path
10. Responsive layout: board scales on mobile, controls stack vertically
11. Wire PlinkoGame into App.tsx
