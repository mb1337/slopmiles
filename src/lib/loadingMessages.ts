import { useEffect, useState } from 'react';

export const WEEKLY_REVIEW_LOADING_MESSAGES: readonly string[] = [
  "Checking if your 'easy' runs actually stayed in Zone 2...",
  "Counting every hill you pretended didn't hurt...",
  'Inspecting your splits for heroic negative splits...',
  'Sorting your slop miles from your quality miles...',
  'Calculating optimal carb-loading pasta ratios...',
  'Arguing with your GPS watch about that weird mileage jump...',
  'Double-checking you did not secretly race your recovery jog...',
  'Consulting the ancient scrolls of 80/20 training...',
  'Scanning for sneaky cadence lock on your heart rate graph...',
  'Checking whether your daily trainers have another 100 miles left...',
  'Measuring your aerobic drift (strictly no judgment)...',
  'Balancing mileage gains against shin-splint karma...',
  'Lacing up the supershoes and crunching your weekly load...',
  'Giving your foam roller a pep talk for next week...',
  'Checking the taper-tantrum forecast...',
  'Finding the exact sweet spot between PRs and nap time...',
  'Making sure your Strava kudos-to-mile ratio stays healthy...',
  'Mapping out next week’s long run and mid-run snack strategy...',
  'Translating heavy legs into smarter recovery days...',
  'Crunching time on feet so your legs get all the credit...',
];

export const COACH_CHAT_LOADING_MESSAGES: readonly string[] = [
  'Coach is lacing up the clipboard...',
  'Checking your splits and coach’s notebook...',
  'Doing quick pace-band math...',
  'Scanning this week’s mileage for wiggle room...',
  'Consulting the pacing chart (and your calves)...',
  'Stretching the hamstrings before replying...',
  'Reviewing your Zone 2 honesty score...',
  'Adjusting the workout dial — hold your gels...',
  'Flipping through the coach’s notebook...',
  'Crunching recovery time vs. ambition...',
  'Taping up a fresh game plan...',
  'Double-checking your legs’ veto power...',
  'Sharpening the red pen for this week’s plan...',
  'Making sure your easy days stay actually easy...',
  'Looking for sneaky ways to keep your legs fresh...',
  'Reading the Strava tea leaves...',
  'Checking if we can trade hills for pancakes...',
  'Tuning your paces to match how you feel...',
];

function shuffleIndices(length: number): number[] {
  const order = Array.from({ length }, (_, idx) => idx);
  for (let i = order.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return order;
}

export function useRotatingLoadingMessage(
  messages: readonly string[],
  active: boolean,
  intervalMs = 3000
): { message: string; tick: number } {
  const [state, setState] = useState<{ order: number[]; pos: number; tick: number }>(() => ({
    order: shuffleIndices(messages.length),
    pos: 0,
    tick: 0,
  }));

  useEffect(() => {
    if (!active || messages.length === 0) return;

    // Pick a fresh shuffled order whenever a new loading cycle starts
    setState((prev) => ({
      order: shuffleIndices(messages.length),
      pos: 0,
      tick: prev.tick + 1,
    }));

    const timer = window.setInterval(() => {
      setState((prev) => {
        const nextPos = prev.pos + 1;
        if (nextPos >= prev.order.length) {
          const nextOrder = shuffleIndices(messages.length);
          // Avoid repeating the same message twice in a row across cycle boundary
          const lastIdx = prev.order[prev.order.length - 1];
          if (nextOrder.length > 1 && nextOrder[0] === lastIdx) {
            [nextOrder[0], nextOrder[1]] = [nextOrder[1], nextOrder[0]];
          }
          return { order: nextOrder, pos: 0, tick: prev.tick + 1 };
        }
        return { order: prev.order, pos: nextPos, tick: prev.tick + 1 };
      });
    }, intervalMs);

    return () => window.clearInterval(timer);
  }, [active, messages, intervalMs]);

  const idx = state.order[state.pos] ?? 0;
  return {
    message: messages[idx] ?? messages[0] ?? 'Loading...',
    tick: state.tick,
  };
}
