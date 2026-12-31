/**
 * The switch for the AI coach. While it's off, nothing may ask a model anything: the functions that
 * every coach run and Google Decisions question go through check here, and so do the routes and
 * schedules that would only fail later.
 */
import { isCoachEnabled } from '../db.js';

export class CoachOffError extends Error {
  readonly status = 403;
  readonly code = 'COACH_OFF';
  constructor() {
    super('The AI coach is turned off. Turn it on in Settings → Coach.');
    this.name = 'CoachOffError';
  }
}

export function assertCoachEnabled(): void {
  if (!isCoachEnabled()) throw new CoachOffError();
}
