import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { readCoachWorkspaceResult } from '../server/services/weeklyCoach.js';

const missingOutput = () => {
  throw new Error('Coach output/assessment.md is missing or empty.');
};

describe('readCoachWorkspaceResult', () => {
  it('returns the result when the output is valid', () => {
    assert.deepEqual(readCoachWorkspaceResult(() => ({ ok: true }), 'Done.'), { ok: true });
  });

  it("adds the coach's last message when the output check fails", () => {
    const errorLog = mock.method(console, 'error', () => {});
    try {
      assert.throws(
        () =>
          readCoachWorkspaceResult(
            missingOutput,
            'The sandbox blocked shell execution,\n\nand the fallback file write failed.'
          ),
        (err: Error) => {
          assert.equal(
            err.message,
            'Coach output/assessment.md is missing or empty. Coach\'s last message: "The sandbox blocked shell execution, and the fallback file write failed."'
          );
          assert.ok(err.cause instanceof Error);
          return true;
        }
      );
      assert.equal(errorLog.mock.callCount(), 1);
    } finally {
      errorLog.mock.restore();
    }
  });

  it('truncates a long coach message', () => {
    const errorLog = mock.method(console, 'error', () => {});
    try {
      assert.throws(
        () => readCoachWorkspaceResult(missingOutput, 'x'.repeat(800)),
        (err: Error) => {
          assert.ok(err.message.endsWith(`"${'x'.repeat(500)}…"`));
          return true;
        }
      );
    } finally {
      errorLog.mock.restore();
    }
  });

  it('rethrows the original error when the coach said nothing', () => {
    const errorLog = mock.method(console, 'error', () => {});
    const original = new Error('Coach output/review.md is missing or empty.');
    try {
      assert.throws(
        () =>
          readCoachWorkspaceResult(() => {
            throw original;
          }, '   '),
        (err: Error) => err === original
      );
      assert.equal(errorLog.mock.callCount(), 1);
    } finally {
      errorLog.mock.restore();
    }
  });
});
