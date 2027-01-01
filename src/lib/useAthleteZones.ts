import { useEffect, useMemo, useState } from 'react';
import { athleteZones, type AthleteZones } from '../../shared/targetZones';
import type { FitnessHealth } from '../../shared/types';
import { api } from './api';

/**
 * What the athlete's zones are now. `hasLoaded` is false while their heart rates are on the way.
 */
export function useAthleteZones(
  vdot: number | undefined,
  /** From the athlete's profile. Without one, the one estimated from their runs is used. */
  maxHeartRate: number | null | undefined
): { athlete: AthleteZones; isFromApple: boolean; hasLoaded: boolean } {
  const [health, setHealth] = useState<FitnessHealth | null>();
  useEffect(() => {
    let isCurrent = true;
    api.getFitness().then(
      (fitness) => {
        if (isCurrent) setHealth(fitness.health);
      },
      // Zones then go by their names.
      () => undefined
    );
    return () => {
      isCurrent = false;
    };
  }, []);
  return useMemo(
    () => ({
      athlete: athleteZones(vdot, maxHeartRate, health),
      isFromApple: health?.zonesSource === 'apple_health',
      hasLoaded: health !== undefined,
    }),
    [vdot, maxHeartRate, health]
  );
}
