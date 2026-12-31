import { useCallback, useEffect, useState } from 'react';
import type { MeasuredCourse, SavedWorkout, WorkoutTemplate } from '../../shared/types';
import { newId } from './newId';
import { api, AuthRequiredError } from './api';

export interface WorkoutLibrary {
  /** Null until it has loaded. */
  workouts: SavedWorkout[] | null;
  courses: MeasuredCourse[];
  error: string | null;
  save: (workout: WorkoutTemplate, id?: string) => Promise<void>;
  /** Moves it up in the list of workouts used last. */
  markUsed: (saved: SavedWorkout) => void;
  remove: (id: string) => Promise<void>;
}

/** The athlete's saved workouts, and the courses that they can take place on. */
export function useWorkoutLibrary(): WorkoutLibrary {
  const [workouts, setWorkouts] = useState<SavedWorkout[] | null>(null);
  const [courses, setCourses] = useState<MeasuredCourse[]>([]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let isCurrent = true;
    Promise.all([api.getSavedWorkouts(), api.getCourses()]).then(
      ([library, measured]) => {
        if (!isCurrent) return;
        setWorkouts(library.workouts);
        setCourses(measured.courses);
      },
      (err: unknown) => {
        if (isCurrent && !(err instanceof AuthRequiredError)) setError(err instanceof Error ? err.message : String(err));
      }
    );
    return () => {
      isCurrent = false;
    };
  }, []);

  const save = useCallback(async (workout: WorkoutTemplate, id = newId()) => {
    setWorkouts((await api.saveWorkout(id, workout)).workouts);
  }, []);
  const markUsed = useCallback((saved: SavedWorkout) => {
    api.saveWorkout(saved.id, saved.workout, new Date().toISOString()).then(
      (library) => setWorkouts(library.workouts),
      () => undefined
    );
  }, []);
  const remove = useCallback(async (id: string) => {
    setWorkouts((await api.deleteSavedWorkout(id)).workouts);
  }, []);
  return { workouts, courses, error, save, markUsed, remove };
}
